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

async function runCompressionPass(
  file: File,
  opts: {
    maxSeconds: number;
    maxEdge: number;
    videoBitsPerSecond: number;
    audioBitsPerSecond: number;
    onProgress?: (pct: number) => void;
  }
): Promise<string> {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') {
    throw new Error('This browser cannot compress large videos automatically.');
  }

  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = false;
  video.volume = 1;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = objectUrl;

  let audioCtx: AudioContext | null = null;
  let stream: MediaStream | null = null;
  let rafId = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('Video load timed out.')), 10_000);
      video.onloadedmetadata = () => {
        window.clearTimeout(timeout);
        resolve();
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

    const audioTracks: MediaStreamTrack[] = [];
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        audioCtx = new AudioCtx();
        await audioCtx.resume().catch(() => {});
        const mediaSource = audioCtx.createMediaElementSource(video);
        const audioDest = audioCtx.createMediaStreamDestination();
        // Route only to MediaStreamAudioDestinationNode so speakers stay silent during compression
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
      // Video may not contain an audio track or Web Audio may be restricted; continue cleanly
    }

    const canvasStream = canvas.captureStream(16);
    const combinedTracks: MediaStreamTrack[] = [
      ...canvasStream.getVideoTracks(),
      ...audioTracks,
    ];
    stream = new MediaStream(combinedTracks);

    const mimeCandidate = pickAudioVideoMime(audioTracks.length > 0);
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
        resolve(new Blob(chunks, { type: mimeCandidate || 'video/webm' }));
      };
      recorder.onerror = () => reject(new Error('Video compression failed.'));
    });

    video.currentTime = 0;
    try {
      await video.play();
    } catch {
      // Fallback for strict mobile autoplay policies if unmuted play() is blocked
      video.muted = true;
      await video.play().catch(() => {});
    }

    recorder.start(250);

    const startTs = performance.now();
    const drawFrame = () => {
      if (!video.paused && !video.ended) {
        ctx.drawImage(video, 0, 0, width, height);
      }
      const elapsedSec = (performance.now() - startTs) / 1000;
      opts.onProgress?.(Math.min(92, Math.round((elapsedSec / maxDuration) * 90)));
      if (video.ended || elapsedSec >= maxDuration || video.currentTime >= maxDuration) {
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
    if (audioCtx) {
      await audioCtx.close().catch(() => {});
    }
    URL.revokeObjectURL(objectUrl);
  }
}

async function compressVideoToDataUrl(
  file: File,
  onProgress?: (pct: number) => void
): Promise<string> {
  const firstPass = await runCompressionPass(file, {
    maxSeconds: 14,
    maxEdge: 420,
    videoBitsPerSecond: 210_000,
    audioBitsPerSecond: 48_000,
    onProgress,
  });

  if (firstPass.length <= 820_000) {
    return firstPass;
  }

  const compactPass = await runCompressionPass(file, {
    maxSeconds: 9,
    maxEdge: 320,
    videoBitsPerSecond: 160_000,
    audioBitsPerSecond: 32_000,
    onProgress,
  });

  if (compactPass.length > 820_000) {
    throw new Error(
      'Video clip is too large after compression. Please use a shorter clip (under 9s or under 550 KB).'
    );
  }
  return compactPass;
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

  // Attempt direct Firebase Storage upload (fast stall detection preserves user-gesture context)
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
      }, 3_000);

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

  const compactDataUrl = await compressVideoToDataUrl(file, onProgress);
  return {
    kind: 'video',
    src: compactDataUrl,
    name: file.name.slice(0, 120),
  };
}
