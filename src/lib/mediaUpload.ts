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

async function compressVideoToDataUrl(
  file: File,
  onProgress?: (pct: number) => void
): Promise<string> {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') {
    throw new Error('This browser cannot compress large videos automatically.');
  }

  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = objectUrl;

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

    const maxDuration = Math.min(Number(video.duration || 12), 14);
    if (!Number.isFinite(maxDuration) || maxDuration <= 0) {
      throw new Error('Could not read video duration.');
    }

    const srcW = video.videoWidth || 480;
    const srcH = video.videoHeight || 270;
    const scale = Math.min(1, 420 / Math.max(srcW, srcH));
    const width = Math.max(160, Math.round((srcW * scale) / 2) * 2);
    const height = Math.max(120, Math.round((srcH * scale) / 2) * 2);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas video compression is not supported here.');
    }

    const mimeCandidate = MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
      ? 'video/webm;codecs=vp8'
      : MediaRecorder.isTypeSupported('video/webm')
        ? 'video/webm'
        : '';

    const stream = canvas.captureStream(16);
    const recorder = mimeCandidate
      ? new MediaRecorder(stream, { mimeType: mimeCandidate, videoBitsPerSecond: 260_000 })
      : new MediaRecorder(stream, { videoBitsPerSecond: 260_000 });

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
    await video.play().catch(() => {});
    recorder.start(250);

    let rafId = 0;
    const startTs = performance.now();
    const drawFrame = () => {
      if (!video.paused && !video.ended) {
        ctx.drawImage(video, 0, 0, width, height);
      }
      const elapsedSec = (performance.now() - startTs) / 1000;
      onProgress?.(Math.min(92, Math.round((elapsedSec / maxDuration) * 90)));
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
    onProgress?.(100);

    const dataUrl = await readFileAsDataUrl(compressedBlob);
    if (dataUrl.length > 820_000) {
      throw new Error('Video clip is too large after compression. Please use a shorter clip (under 10s or under 550 KB).');
    }
    return dataUrl;
  } finally {
    video.pause();
    video.removeAttribute('src');
    URL.revokeObjectURL(objectUrl);
  }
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

  // First attempt direct Firebase Storage upload (fast, full quality)
  try {
    const cleanExt = ext.replace(/[^a-z0-9]/g, '') || 'mp4';
    const path = `communities/${communityId}/${uid}_${Date.now()}.${cleanExt}`;
    const storageRef = ref(storage, path);

    const downloadUrl = await new Promise<string>((resolve, reject) => {
      const task = uploadBytesResumable(storageRef, file, {
        contentType: file.type || 'video/mp4',
      });
      const stallTimer = window.setTimeout(() => {
        try {
          task.cancel();
        } catch {
          // ignore
        }
        reject(new Error('Storage upload timed out.'));
      }, 12_000);

      task.on(
        'state_changed',
        (snap) => {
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
    // Storage bucket unavailable or rules not enabled: fall back smoothly to inline compact video data URL
  }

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

  const compactDataUrl = await compressVideoToDataUrl(file, onProgress);
  return {
    kind: 'video',
    src: compactDataUrl,
    name: file.name.slice(0, 120),
  };
}
