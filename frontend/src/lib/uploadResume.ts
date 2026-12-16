import { ApiError, request } from './api';
import { get, put, removePrefix } from './cache';
import { base64, unbase64, canonical, utf8 } from './crypto';
import { UploadError } from './uploadErrors';
import type { Keys } from './types';

type FileKind = 'video' | 'thumbnail';

interface ResumeData {
  videoId: string;
  uploadId: string;
  wrapped: Partial<Record<FileKind, string>>;
}

interface Checkpoint {
  data: ResumeData;
  mac: string;
}

interface UploadSession extends ResumeData {
  offsets: Record<FileKind, number>;
  maxPartBytes: number;
  checkpoint: string;
}

/** Authenticate an ordered list of bounded SHA-256 blocks, never exposing the raw file digest. */
const fingerprint = async function (file: Blob, keys: Keys, signal: AbortSignal) {
  const block = 4 * 1024 ** 2;
  const hashes = [];
  for (let offset = 0; offset < file.size; offset += block) {
    signal.throwIfAborted();
    try {
      hashes.push(
        base64(
          new Uint8Array(await crypto.subtle.digest('SHA-256', await file.slice(offset, offset + block).arrayBuffer()))
        )
      );
    } catch (reason) {
      throw new UploadError('file-read', reason);
    }
  }
  signal.throwIfAborted();
  return base64(
    new Uint8Array(await crypto.subtle.sign('HMAC', keys.auth, utf8(canonical(['file-v1', file.size, hashes]))))
  );
};

const validCheckpoint = async function (checkpoint: string, saved: Checkpoint, keys: Keys) {
  try {
    return await crypto.subtle.verify(
      'HMAC',
      keys.auth,
      unbase64(saved.mac),
      utf8(canonical([checkpoint, saved.data]))
    );
  } catch {
    return false;
  }
};

/** Checkpoints bind a file pair to one account and target, with only wrapped keys stored on disk. */
const beginUpload = async function (
  namespace: string,
  target: string | undefined,
  files: { kind: FileKind; size: number; fingerprint: string }[],
  keys: Keys,
  signal: AbortSignal
): Promise<UploadSession> {
  const checkpoint = namespace + 'upload:' + canonical([target ?? null, files]);
  const saved = await get<Checkpoint>(checkpoint);
  if (saved && (await validCheckpoint(checkpoint, saved, keys))) {
    const { videoId, uploadId } = saved.data;
    try {
      const result = await request(`/api/video/upload/${videoId}/${uploadId}/resume`, { method: 'POST', signal });
      const { video, thumbnail, maxPartBytes } = await result.json();
      return { ...saved.data, offsets: { video, thumbnail }, maxPartBytes, checkpoint };
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
      await removePrefix(checkpoint);
    }
  }

  const videoId = target ?? crypto.randomUUID();
  const response = await request(`/api/video/upload/${videoId}/start`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ files: files.map(({ kind, size }) => ({ kind, size })) })
  });
  const { uploadId, maxPartBytes } = await response.json();
  const data: ResumeData = { videoId, uploadId, wrapped: {} };
  for (const { kind } of files) {
    const fileKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
    data.wrapped[kind] = base64(new Uint8Array(await crypto.subtle.wrapKey('raw', fileKey, keys.encryption, 'AES-KW')));
  }
  const mac = base64(new Uint8Array(await crypto.subtle.sign('HMAC', keys.auth, utf8(canonical([checkpoint, data])))));
  await put(checkpoint, { data, mac });
  return { ...data, offsets: { video: 0, thumbnail: 0 }, maxPartBytes, checkpoint };
};

const forgetUpload = async function ({ checkpoint, videoId, uploadId }: UploadSession) {
  await removePrefix(checkpoint).catch(() => undefined);
  await request(`/api/video/upload/${videoId}/${uploadId}`, {
    method: 'DELETE',
    signal: AbortSignal.timeout(5000)
  }).catch(() => undefined);
};

export { beginUpload, fingerprint, forgetUpload, type UploadSession };
