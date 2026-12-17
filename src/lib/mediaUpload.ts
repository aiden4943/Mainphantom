import { compressImageFile } from './imageCompress';
import { getDownloadURL, ref, uploadBytesResumable } from 'firebase/storage';
import { storage } from './firebase';

export interface PreparedCommunityMedia {
  kind: 'image' | 'video';
  src: string;
  name: string;
}

const IMAGE_MIME_SET = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const VIDEO_MIME_SET = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-m4v',
  'video/ogg',
]);

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Unable to read media file.'));
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Invalid media file data.'));
    };
    reader.readAsDataURL(file);
  });
}

function pickAudioVideoMime(hasAudio: boolean): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = hasAudio
    ? [
        'video/webm;codecs=vp8,opus',
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=h264,opus',
        'video/webm',
        'video/mp4;codecs=avc1,mp4a',
        'video/mp4',
      ]
    : ['video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
  return candidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
}

function toCleanDataUrlMime(mimeCandidate: string): string {
  // Never include ";codecs=vp8,opus" in Blob.type for readAsDataURL because the comma breaks RFC 2397 data: URLs
  if (mimeCandidate.toLowerCase().includes('mp4')) return 'video/mp4';
  return 'video/webm';
}

async function verifyDataUrlPlayable(dataUrl: string): Promise<boolean> {
  return new Promise((resolve) => {
    const testVideo = document.createElement('video');
    testVideo.preload = 'metadata';
    testVideo.muted = true;
    testVideo.playsInline = true;
    const timer = window.setTimeout(() => {
      cleanup();
      resolve(false);
    }, 3_000);
    const cleanup = () => {
      window.clearTimeout(timer);
      testVideo.onloadedmetadata = null;
      testVideo.onerror = null;
      testVideo.removeAttribute('src');
    };
    testVideo.onloadedmetadata = () => {
      const ok = testVideo.videoWidth > 0 && testVideo.videoHeight > 0;
      cleanup();
      resolve(ok);
    };
    testVideo.onerror = () => {
      cleanup();
      resolve(false);
    };
    testVideo.src = dataUrl;
  });
}

async function runCompressionPass(
  file: File,
  opts: {
    maxSeconds: number;
    maxEdge: number;
    videoBitsPerSecond: number;
    audioBitsPerSecond: number;
    includeAudio: boolean;
    preUnlockedAudioCtx?: AudioContext | null;
    onProgress?: (pct: number) => void;
  }
): Promise<string> {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') {
    throw new Error('This browser cannot compress large videos automatically.');
  }

  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = !opts.includeAudio;
  video.volume = 1;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = objectUrl;

  let localAudioCtx: AudioContext | null = null;
  let stream: MediaStream | null = null;
  let rafId = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('Video load timed out.')), 10_000);
      const onReady = () => {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          window.clearTimeout(timeout);
          resolve();
        }
      };
      video.onloadeddata = onReady;
      video.onloadedmetadata = () => {
        if (video.readyState >= 2) onReady();
      };
      video.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error('Could not decode this video format in the browser.'));
      };
    });

    const maxDuration = Math.min(Number(video.duration || opts.maxSeconds), opts.maxSeconds);
    if (!Number.isFinite(maxDuration) || maxDuration <= 0) {
      throw new Error('Could not read video duration.');
    }

    const srcW = video.videoWidth || 480;
    const srcH = video.videoHeight || 270;
    const scale = Math.min(1, opts.maxEdge / Math.max(srcW, srcH));
    const width = Math.max(160, Math.round((srcW * scale) / 2) * 2);
    const height = Math.max(120, Math.round((srcH * scale) / 2) * 2);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas video compression is not supported here.');
    }

    // Paint initial frame immediately so stream is never empty
    ctx.drawImage(video, 0, 0, width, height);

    const audioTracks: MediaStreamTrack[] = [];
    if (opts.includeAudio) {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        const activeCtx =
          opts.preUnlockedAudioCtx && opts.preUnlockedAudioCtx.state !== 'closed'
            ? opts.preUnlockedAudioCtx
            : AudioCtx
              ? new AudioCtx()
              : null;
        if (activeCtx) {
          if (!opts.preUnlockedAudioCtx) localAudioCtx = activeCtx;
          if (activeCtx.state === 'suspended') {
            await activeCtx.resume().catch(() => {});
          }
          const mediaSource = activeCtx.createMediaElementSource(video);
          const audioDest = activeCtx.createMediaStreamDestination();
          // Route audio only to recorder destination so speakers remain silent during compression
          mediaSource.connect(audioDest);
          audioTracks.push(...audioDest.stream.getAudioTracks());
        } else {
          const capVideo = video as HTMLVideoElement & {
            captureStream?: () => MediaStream;
            mozCaptureStream?: () => MediaStream;
          };
          const vidStream = capVideo.captureStream?.() || capVideo.mozCaptureStream?.();
          if (vidStream) {
            audioTracks.push(...vidStream.getAudioTracks());
          }
        }
      } catch {
        // Continue cleanly without audio track if browser blocks Web Audio routing
      }
    }

    const canvasStream = canvas.captureStream(16);
    const combinedTracks: MediaStreamTrack[] = [
      ...canvasStream.getVideoTracks(),
      ...audioTracks,
    ];
    stream = new MediaStream(combinedTracks);

    const mimeCandidate = pickAudioVideoMime(audioTracks.length > 0);
    const cleanBlobMime = toCleanDataUrlMime(mimeCandidate);
    const recorderOptions: MediaRecorderOptions =
      audioTracks.length > 0
        ? {
            videoBitsPerSecond: opts.videoBitsPerSecond,
            audioBitsPerSecond: opts.audioBitsPerSecond,
          }
        : {
            videoBitsPerSecond: opts.videoBitsPerSecond + 30_000,
          };
    if (mimeCandidate) {
      recorderOptions.mimeType = mimeCandidate;
    }

    const recorder = new MediaRecorder(stream, recorderOptions);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const donePromise = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => {
        resolve(new Blob(chunks, { type: cleanBlobMime }));
      };
      recorder.onerror = () => reject(new Error('Video compression failed.'));
    });

    video.currentTime = 0;
    try {
      await video.play();
    } catch {
      video.muted = true;
      await video.play().catch(() => {});
    }

    recorder.start(250);

    let framesDrawn = 0;
    const startTs = performance.now();
    const drawFrame = () => {
      if (!video.paused && !video.ended && video.readyState >= 2) {
        ctx.drawImage(video, 0, 0, width, height);
        framesDrawn += 1;
      }
      const elapsedSec = (performance.now() - startTs) / 1000;
      opts.onProgress?.(Math.min(92, Math.round((elapsedSec / maxDuration) * 90)));
      if (video.ended || elapsedSec >= maxDuration || video.currentTime >= maxDuration) {
        if (video.readyState >= 2) {
          ctx.drawImage(video, 0, 0, width, height);
        }
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
        video.pause();
        return;
      }
      rafId = requestAnimationFrame(drawFrame);
    };
    rafId = requestAnimationFrame(drawFrame);

    const compressedBlob = await donePromise;
    cancelAnimationFrame(rafId);

    if (compressedBlob.size < 1500 || framesDrawn === 0) {
      throw new Error('Compressed video output was empty.');
    }

    opts.onProgress?.(100);
    return await readFileAsDataUrl(compressedBlob);
  } finally {
    if (rafId) cancelAnimationFrame(rafId);
    video.pause();
    video.removeAttribute('src');
    stream?.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        // ignore
      }
    });
    if (localAudioCtx) {
      await localAudioCtx.close().catch(() => {});
    }
    URL.revokeObjectURL(objectUrl);
  }
}

async function compressVideoToDataUrl(
  file: File,
  preUnlockedAudioCtx: AudioContext | null,
  onProgress?: (pct: number) => void
): Promise<string> {
  const attempts = [
    { maxSeconds: 14, maxEdge: 420, videoBitsPerSecond: 210_000, audioBitsPerSecond: 48_000, includeAudio: true },
    { maxSeconds: 9, maxEdge: 320, videoBitsPerSecond: 160_000, audioBitsPerSecond: 32_000, includeAudio: true },
    { maxSeconds: 10, maxEdge: 360, videoBitsPerSecond: 220_000, audioBitsPerSecond: 0, includeAudio: false },
  ];

  for (const cfg of attempts) {
    try {
      const dataUrl = await runCompressionPass(file, {
        ...cfg,
        preUnlockedAudioCtx: cfg.includeAudio ? preUnlockedAudioCtx : null,
        onProgress,
      });
      if (dataUrl.length <= 820_000 && (await verifyDataUrlPlayable(dataUrl))) {
        return dataUrl;
      }
    } catch {
      // Try next fallback pass
    }
  }

  throw new Error(
    'Could not prepare this video for chat. Please try a shorter MP4 clip (under 10s).'
  );
}

export async function prepareCommunityMedia(params: {
  file: File;
  communityId: string;
  uid: string;
  onProgress?: (pct: number) => void;
}): Promise<PreparedCommunityMedia> {
  const { file, communityId, uid, onProgress } = params;
  const mime = (file.type || '').toLowerCase();
  const ext = (file.name.split('.').pop() || '').toLowerCase();

  const isImage =
    IMAGE_MIME_SET.has(mime) || (!mime && ['jpg', 'jpeg', 'png', 'webp'].includes(ext));
  const isVideo =
    VIDEO_MIME_SET.has(mime) ||
    mime.startsWith('video/') ||
    (!mime && ['mp4', 'webm', 'mov', 'm4v', 'ogv'].includes(ext));

  if (isImage) {
    onProgress?.(40);
    const dataUrl = await compressImageFile(file);
    onProgress?.(100);
    return {
      kind: 'image',
      src: dataUrl,
      name: file.name.slice(0, 120),
    };
  }

  if (!isVideo) {
    throw new Error('Please choose a valid picture (PNG, JPG, WebP) or video (MP4, WebM, MOV).');
  }

  if (file.size > 25 * 1024 * 1024) {
    throw new Error('Video must be under 25 MB.');
  }

  // Fast path: small videos preserve 100% original audio and video immediately
  if (file.size <= 580_000) {
    onProgress?.(60);
    const dataUrl = await readFileAsDataUrl(file);
    onProgress?.(100);
    return {
      kind: 'video',
      src: dataUrl,
      name: file.name.slice(0, 120),
    };
  }

  // Pre-unlock AudioContext synchronously while the user gesture is fresh
  let unlockedAudioCtx: AudioContext | null = null;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      unlockedAudioCtx = new AudioCtx();
      void unlockedAudioCtx.resume().catch(() => {});
    }
  } catch {
    unlockedAudioCtx = null;
  }

  try {
    // Attempt direct Firebase Storage upload (short stall window preserves user gesture)
    try {
      const cleanExt = ext.replace(/[^a-z0-9]/g, '') || 'mp4';
      const path = `communities/${communityId}/${uid}_${Date.now()}.${cleanExt}`;
      const storageRef = ref(storage, path);

      const downloadUrl = await new Promise<string>((resolve, reject) => {
        const task = uploadBytesResumable(storageRef, file, {
          contentType: file.type || 'video/mp4',
        });
        let hasProgress = false;
        const stallTimer = window.setTimeout(() => {
          if (!hasProgress) {
            try {
              task.cancel();
            } catch {
              // ignore
            }
            reject(new Error('Storage upload timed out.'));
          }
        }, 1_800);

        task.on(
          'state_changed',
          (snap) => {
            if (snap.bytesTransferred > 0) {
              hasProgress = true;
            }
            if (snap.totalBytes > 0) {
              onProgress?.(Math.min(95, Math.round((snap.bytesTransferred / snap.totalBytes) * 95)));
            }
          },
          (err) => {
            window.clearTimeout(stallTimer);
            reject(err);
          },
          async () => {
            window.clearTimeout(stallTimer);
            try {
              const url = await getDownloadURL(task.snapshot.ref);
              onProgress?.(100);
              resolve(url);
            } catch (e) {
              reject(e);
            }
          }
        );
      });

      if (downloadUrl && downloadUrl.length <= 820_000) {
        return {
          kind: 'video',
          src: downloadUrl,
          name: file.name.slice(0, 120),
        };
      }
    } catch {
      // Storage bucket unavailable or rules not enabled: fall back to audio-preserving compact video
    }

    const compactDataUrl = await compressVideoToDataUrl(file, unlockedAudioCtx, onProgress);
    return {
      kind: 'video',
      src: compactDataUrl,
      name: file.name.slice(0, 120),
    };
  } finally {
    if (unlockedAudioCtx && unlockedAudioCtx.state !== 'closed') {
      await unlockedAudioCtx.close().catch(() => {});
    }
  }
}
