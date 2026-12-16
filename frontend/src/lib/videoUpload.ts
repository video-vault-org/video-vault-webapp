import { json } from './api';
import { inspect, type MediaReport } from './compatibility';
import { encryptText, encryptedFileSize, sign } from './crypto';
import { uploadFiles, type UploadFile, type UploadProgress } from './uploadFiles';
import { beginUpload, fingerprint, forgetUpload } from './uploadResume';
import type { Keys, PlainVideo, Video } from './types';

interface Draft {
  title: string;
  description: string;
  recorded: string;
  meta: Record<string, unknown>;
  video: File;
  thumbnail: File;
}

interface UploadInput {
  namespace: string;
  keys: Keys;
  videos: PlainVideo[];
  signal: AbortSignal;
  report?: MediaReport;
  onProgress: (progress: UploadProgress) => void;
  confirmDuplicate?: (title: string) => boolean;
}

class DuplicateVideo extends Error {}

const uploadMedia = async function (files: UploadFile[], input: UploadInput, target?: string) {
  const { namespace, keys, videos, signal, onProgress, confirmDuplicate } = input;
  const manifest = [];
  for (const { kind, file } of files) {
    const hash = await fingerprint(file, keys, signal);
    const duplicate =
      kind === 'video' && videos.find((entry) => entry.videoId !== target && entry.meta.__fingerprint === hash);
    if (duplicate && !confirmDuplicate?.(duplicate.plainTitle)) throw new DuplicateVideo();
    manifest.push({ kind, size: encryptedFileSize(file.size), fingerprint: hash });
  }
  const session = await beginUpload(namespace, target, manifest, keys, signal);
  await uploadFiles({ videoId: session.videoId, files, key: keys.encryption, signal, onProgress, resume: session });
  signal.throwIfAborted();
  return { session, hash: manifest.find(({ kind }) => kind === 'video')?.fingerprint };
};

const mediaMetadata = function (meta: Record<string, unknown>, hash: string, report?: MediaReport) {
  const next: Record<string, unknown> = { ...meta, __fingerprint: hash };
  delete next.__duration;
  if (report?.duration && Number.isFinite(report.duration) && report.duration > 0) next.__duration = report.duration;
  return next;
};

/** Single and folder imports share the exact same encrypted submit path. */
const createVideo = async function (draft: Draft, input: UploadInput): Promise<PlainVideo> {
  const { title, description, recorded, meta, video, thumbnail } = draft;
  const { keys, signal } = input;
  const report = input.report ?? (await inspect(video).catch(() => undefined));
  const { session, hash } = await uploadMedia(
    [
      { kind: 'video', file: video },
      { kind: 'thumbnail', file: thumbnail }
    ],
    input
  );
  const { videoId } = session;
  const item: Video = {
    videoId,
    title: await encryptText(title, 'title', videoId, keys),
    description: await encryptText(description, 'description', videoId, keys),
    recorded,
    meta: mediaMetadata(meta, hash!, report),
    videoMimeType: report?.mime || video.type || 'application/octet-stream',
    thumbnailMimeType: thumbnail.type || 'image/jpeg',
    deleted: false,
    hmac: '',
    lastModified: new Date().toISOString()
  };
  item.hmac = await sign(item, keys);
  signal.throwIfAborted();
  await json('/api/video/submit', item);
  await forgetUpload(session);
  return { ...item, plainTitle: title, plainDescription: description };
};

export { createVideo, DuplicateVideo, mediaMetadata, uploadMedia, type Draft };
