import { request } from './api';
import { writeOffline, type OfflineManifest } from './cache';
import { decrypt, decryptChunk, decryptText, layout, STRIDE, unwrapFile, verify, WRAPPED } from './crypto';
import { remoteCipher } from './ranges';
import { TRANSFER_CHUNKS } from './transferSizing';
import type { CommentDto, Keys, Video } from './types';

interface SaveOptions {
  namespace: string;
  approve: (bytes: number) => boolean;
}

/** Authenticate server bytes a block at a time. Never persist plaintext or publish an incomplete download. */
const checkVideoFile = async function (video: Video, keys: Keys, signal: AbortSignal, progress: (fraction: number) => void, save?: SaveOptions) {
  const { size, read } = await remoteCipher(video, signal);
  const { count } = layout(size);
  if (save) {
    const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
    signal.throwIfAborted();
    if (estimate?.quota !== undefined && estimate.usage !== undefined && size > estimate.quota - estimate.usage) throw new DOMException('Storage full', 'QuotaExceededError');
    if (!save.approve(size)) return;
  }
  const header = await read(0, WRAPPED - 1, signal);
  const key = await unwrapFile(header, keys);
  const manifest: OfflineManifest = {
    videoId: video.videoId,
    id: crypto.randomUUID(),
    size,
    version: video.hmac,
    header,
    complete: false,
    started: Date.now()
  };
  signal.throwIfAborted();
  if (save) await writeOffline(save.namespace, manifest, 'begin');
  try {
    for (let first = 0; first < count; first += TRANSFER_CHUNKS) {
      signal.throwIfAborted();
      const last = Math.min(count, first + TRANSFER_CHUNKS);
      const bytes = await read(WRAPPED + first * STRIDE, Math.min(size, WRAPPED + last * STRIDE) - 1, signal);
      for (let i = first; i < last; i++) {
        signal.throwIfAborted();
        const offset = (i - first) * STRIDE;
        await decryptChunk(bytes.subarray(offset, offset + STRIDE), key, 'video', video.videoId + '.video', i, count);
      }
      if (save) await writeOffline(save.namespace, manifest, { index: first / TRANSFER_CHUNKS, bytes });
      progress(last / count);
    }
    signal.throwIfAborted();
    if (save) await writeOffline(save.namespace, manifest, 'finish');
  } catch (error) {
    if (save) await writeOffline(save.namespace, manifest, 'remove').catch(() => {});
    throw error;
  }
  return manifest;
};

/** Read the archive from its origin. Deleted markers are deliberately not authenticated. */
const checkArchive = async function (keys: Keys, signal: AbortSignal, progress: (fraction: number) => void, failed: (id: string, part: 'metadata' | 'thumbnail' | 'comments' | 'video') => void) {
  const catalog: Video[] = await (await request('/api/video/0', { signal })).json();
  const videos = catalog.filter((video) => !video.deleted);
  for (const [index, video] of videos.entries()) {
    signal.throwIfAborted();
    const id = encodeURIComponent(video.videoId);
    let part: Parameters<typeof failed>[1] = 'metadata';
    try {
      await verify(video, keys);
      await decryptText(video.title, 'title', video.videoId, keys);
      await decryptText(video.description, 'description', video.videoId, keys);
      part = 'thumbnail';
      const thumbnail = await (await request('/api/video/thumbnail/' + id, { signal })).blob();
      await decrypt(thumbnail, 'thumbnail', video.videoId + '.thumbnail', keys);
      part = 'comments';
      let cursor = '';
      const seen = new Set<string>();
      do {
        signal.throwIfAborted();
        const page: { comments: CommentDto[]; cursor: string } = await (await request('/api/comments/' + id + '?pagesize=100&cursor=' + encodeURIComponent(cursor), { signal })).json();
        for (const comment of page.comments) {
          if (comment.deleted) continue;
          if (comment.videoId !== video.videoId) throw new Error('integrity');
          await verify(comment, keys);
          await decryptText(comment.content, 'comment', comment.commentId, keys);
        }
        cursor = page.cursor;
        if (seen.has(cursor)) throw new Error('pagination');
        seen.add(cursor);
      } while (cursor);
      part = 'video';
      await checkVideoFile(video, keys, signal, (fraction) => progress((index + fraction) / videos.length));
    } catch {
      signal.throwIfAborted();
      failed(video.videoId, part);
    }
    progress((index + 1) / videos.length);
  }
  return videos.length;
};

export { checkArchive, checkVideoFile };
