import { request } from './api';
import { writeOffline, type OfflineManifest } from './cache';
import {
  CHUNK,
  encryptedFileSize,
  sign,
  decrypt,
  decryptChunk,
  decryptText,
  layout,
  STRIDE,
  unwrapFile,
  verify,
  WRAPPED
} from './crypto';
import { DownloadError, mediaErrorDetails } from './downloadErrors';
import { fileFingerprint } from './fileFingerprint';
import { cipherRange, remoteCipher } from './ranges';
import { TRANSFER_CHUNKS } from './transferSizing';
import type { CommentDto, Keys, Video } from './types';

type Part = 'metadata' | 'thumbnail' | 'comments' | 'video' | 'duration' | 'skipped' | 'save' | 'conflict';

interface Selection {
  full: boolean;
  duration: boolean;
  fingerprint: boolean;
}

interface Plan extends Selection {
  videos: Video[];
  bytes: number;
  extra: number;
  unknown: number;
}

interface Options {
  plan: Plan;
  current: (videoId: string, fraction: number) => void;
  saved: () => void;
  approveDownload?: (videoId: string, additionalBytes: number) => boolean;
}

interface SaveOptions {
  namespace: string;
  approve: (bytes: number) => boolean;
}

/** Authenticate server bytes a block at a time. Never persist plaintext or publish an incomplete download. */
const checkVideoFile = async function (
  video: Video,
  keys: Keys,
  signal: AbortSignal,
  progress: (fraction: number) => void,
  save?: SaveOptions,
  consume?: (data: Uint8Array, length: number) => Promise<void>
) {
  const { size, read } = await remoteCipher(video, signal);
  const { count, length } = layout(size);
  if (save) {
    const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
    signal.throwIfAborted();
    if (estimate?.quota !== undefined && estimate.usage !== undefined && size > estimate.quota - estimate.usage)
      throw new DOMException('Storage full', 'QuotaExceededError');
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
        const plain = await decryptChunk(
          bytes.subarray(offset, offset + STRIDE),
          key,
          'video',
          video.videoId + '.video',
          i,
          count
        );
        if (consume) await consume(plain, length);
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

const probeLimit = 32 * 1024 ** 2;
// Retain whole chunks from an integrity or fingerprint pass, including the final short chunk.
const prefixLimit = Math.ceil(probeLimit / CHUNK) * CHUNK;
const needsDuration = (video: Video) => !video.meta.__duration;
const needsFingerprint = (video: Video) => !video.meta.__fingerprint;

const catalog = async function (signal: AbortSignal) {
  const entries: Video[] = await (await request('/api/video/0', { signal })).json();
  return entries.filter((video) => !video.deleted);
};

/** Only HEAD requests during estimation. Avoid filling the server's transfer store with unused grants. */
const planArchive = async function (
  selection: Selection,
  signal: AbortSignal,
  progress: (fraction: number) => void
): Promise<Plan> {
  const videos = (await catalog(signal)).filter(
    (v) => selection.full || (selection.duration && needsDuration(v)) || (selection.fingerprint && needsFingerprint(v))
  );
  const plan = { ...selection, videos, bytes: 0, extra: 0, unknown: 0 };
  let next = 0,
    done = 0;
  const estimate = async function () {
    while (next < videos.length) {
      signal.throwIfAborted();
      const video = videos[next++];
      try {
        const response = await request('/api/video/file/' + encodeURIComponent(video.videoId) + '?sizeOnly=1', {
          method: 'HEAD',
          signal
        });
        const size = Number(response.headers.get('Content-Length'));
        const { length } = layout(size);
        const entire = selection.full || (selection.fingerprint && needsFingerprint(video));
        if (entire) plan.bytes += size;
        if (selection.duration && needsDuration(video) && (!entire || length > prefixLimit)) {
          const reusable = entire ? (prefixLimit / CHUNK) * STRIDE : 0;
          plan.extra += Math.min(size - reusable, probeLimit);
        }
      } catch {
        signal.throwIfAborted();
        plan.unknown++;
      }
      progress(++done / videos.length);
    }
  };

  await Promise.all(Array.from({ length: 4 }, estimate));
  return plan;
};

/** Cache only ciphertext outside the verified prefix. Each entry covers whole authenticated chunks. */
const durationOf = async function (
  video: Video,
  keys: Keys,
  signal: AbortSignal,
  prefix: Uint8Array,
  length: number | undefined,
  videoNumber: number,
  approveDownload: Options['approveDownload'],
  progress: (fraction: number) => void
) {
  let source: Awaited<ReturnType<typeof remoteCipher>> | undefined;
  let key: CryptoKey | undefined;
  let fileBytes = length;
  let remaining = probeLimit - WRAPPED;
  let stage = 'open-media';
  let requestedRange: { from: number; to: number } | undefined;
  try {
    if (fileBytes === undefined) {
      source = await remoteCipher(video, signal);
      fileBytes = layout(source.size).length;
    }
    const size = fileBytes;
    const encryptedSize = encryptedFileSize(size);
    const { count } = layout(encryptedSize);
    const firstMissing = Math.ceil(prefix.length / CHUNK);
    const blocks = new Map<number, { first: number; blob: Blob }>();
    let missingBytes = Math.max(0, encryptedSize - WRAPPED - firstMissing * STRIDE);

    // Skip cached islands on seeks and bound every backend request to one transfer packet.
    const fetchMissing = async function (first: number, last: number, approved = false): Promise<void> {
      const initial = missingBytes;
      for (let i = Math.max(firstMissing, first); i <= last; ) {
        signal.throwIfAborted();
        if (blocks.has(i)) {
          i++;
          continue;
        }
        let next = i + 1;
        while (next <= last && next - i < TRANSFER_CHUNKS && !blocks.has(next)) next++;
        const from = WRAPPED + i * STRIDE;
        const end = Math.min(encryptedSize, WRAPPED + next * STRIDE);
        if (!approved && end - from > remaining) {
          if (!approveDownload?.(video.videoId, missingBytes)) {
            stage = 'declined';
            throw new Error('Download declined');
          }
          signal.throwIfAborted();
          return fetchMissing(firstMissing, count - 1, true);
        }
        stage = 'open-media';
        source ??= await remoteCipher(video, signal);
        stage = 'size-mismatch';
        if (source.size !== encryptedSize) throw new Error('size');
        stage = 'read-video';
        key ??= await unwrapFile(await source.read(0, WRAPPED - 1, signal), keys);
        const data = await source.read(from, end - 1, signal);
        const block = { first: i, blob: new Blob([data]) };
        while (i < next) blocks.set(i++, block);
        missingBytes -= data.length;
        remaining -= data.length;
        if (approved) progress(1 - missingBytes / initial);
      }
    };

    const read = async function (bytesNeeded: number, offset: number) {
      signal.throwIfAborted();
      const end = Math.min(offset + bytesNeeded, size);
      if (end <= prefix.length) return prefix.slice(offset, end);
      requestedRange = { from: offset, to: end - 1 };
      stage = 'calculate-range';
      const { first, last } = cipherRange(offset, end - 1, encryptedSize);
      await fetchMissing(first, last);
      const result = new Uint8Array(end - offset);
      if (offset < prefix.length) result.set(prefix.subarray(offset, end));
      stage = 'read-video';
      for (let i = Math.max(first, firstMissing); i <= last; i++) {
        signal.throwIfAborted();
        const block = blocks.get(i)!;
        const start = (i - block.first) * STRIDE;
        const bytes = new Uint8Array(await block.blob.slice(start, start + STRIDE).arrayBuffer());
        let plain: Uint8Array;
        try {
          plain = await decryptChunk(bytes, key!, 'video', video.videoId + '.video', i, count);
        } catch (error) {
          throw new DownloadError('decryption', 'decryption', error);
        }
        const pos = i * CHUNK;
        result.set(plain.subarray(Math.max(0, offset - pos), end - pos), Math.max(0, pos - offset));
      }
      stage = 'analyze';
      return result;
    };

    stage = 'load-mediainfo';
    const { inspectSource } = await import('./compatibility');
    stage = 'analyze';
    const report = await inspectSource(size, read);
    signal.throwIfAborted();
    stage = 'invalid-duration';
    if (!report.duration || !Number.isFinite(report.duration) || report.duration <= 0) throw new Error('duration');
    return report.duration;
  } catch (error) {
    if (stage === 'declined' && !signal.aborted) return undefined;
    if (!signal.aborted) {
      const details = mediaErrorDetails(error);
      console.error('Video duration analysis failed', {
        videoNumber,
        stage,
        ...details,
        ...(error instanceof DownloadError ? { phase: error.phase, reason: details.httpStatus ? 'http' : error.reason } : {}),
        fileBytes,
        prefixBytes: prefix.length,
        ...(stage === 'read-video' || stage === 'calculate-range' ? { requestedRange } : {})
      });
    }
    throw error;
  }
};

const saveInfo = async function (video: Video, meta: Video['meta'], keys: Keys, signal: AbortSignal) {
  const lastModified = new Date(Math.max(Date.now(), Date.parse(video.lastModified) + 1)).toISOString();
  const hmac = await sign({ ...video, meta, lastModified }, keys);
  await request('/api/video/change/metadata/' + encodeURIComponent(video.videoId), {
    method: 'PATCH',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ metadata: meta, lastModified, hmac, expectedHmac: video.hmac })
  });
};

/** Read the archive from its origin. Deleted markers are deliberately not authenticated. */
const checkArchive = async function (
  keys: Keys,
  signal: AbortSignal,
  progress: (fraction: number) => void,
  failed: (id: string, part: Part) => void,
  options?: Options
) {
  const plan = options?.plan;
  const videos = plan?.videos ?? (await catalog(signal));
  for (const [index, video] of videos.entries()) {
    signal.throwIfAborted();
    const id = encodeURIComponent(video.videoId);
    const report = (fraction: number) => {
      options?.current(video.videoId, fraction);
      progress((index + fraction) / videos.length);
    };
    report(0);
    let part: Part = 'metadata';
    try {
      await verify(video, keys);
      await decryptText(video.title, 'title', video.videoId, keys);
      await decryptText(video.description, 'description', video.videoId, keys);
      if (!plan || plan.full) {
        part = 'thumbnail';
        const thumbnail = await (await request('/api/video/thumbnail/' + id, { signal })).blob();
        await decrypt(thumbnail, 'thumbnail', video.videoId + '.thumbnail', keys);
        part = 'comments';
        let cursor = '';
        const seen = new Set<string>();
        do {
          signal.throwIfAborted();
          const page: { comments: CommentDto[]; cursor: string } = await (
            await request('/api/comments/' + id + '?pagesize=100&cursor=' + encodeURIComponent(cursor), { signal })
          ).json();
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
      }
      const fingerprint = plan?.fingerprint && needsFingerprint(video) ? fileFingerprint(keys) : undefined;
      const duration = plan?.duration && needsDuration(video);
      const meta = { ...video.meta };
      let prefix: Uint8Array = new Uint8Array();
      let length: number | undefined;
      if (!plan || plan.full || fingerprint) {
        part = 'video';
        let used = 0;
        const file = await checkVideoFile(video, keys, signal, report, undefined, async (data, size) => {
          if (fingerprint) await fingerprint.add(data);
          if (duration && !prefix.length) prefix = new Uint8Array(Math.min(size, prefixLimit));
          if (used < prefix.length) {
            const slice = data.subarray(0, prefix.length - used);
            prefix.set(slice, used);
            used += slice.length;
          }
        });
        if (!file) throw new Error('video');
        length = layout(file.size).length;
        prefix = prefix.subarray(0, used);
        if (fingerprint) meta.__fingerprint = await fingerprint.finish();
      }
      if (duration) {
        try {
          const seconds = await durationOf(video, keys, signal, prefix, length, index + 1, options?.approveDownload, report);
          if (seconds !== undefined) meta.__duration = seconds;
          else failed(video.videoId, 'skipped');
        } catch {
          signal.throwIfAborted();
          failed(video.videoId, 'duration');
        }
      }
      if (fingerprint || (duration && meta.__duration)) {
        signal.throwIfAborted();
        part = 'save';
        await saveInfo(video, meta, keys, signal);
        options?.saved();
      }
    } catch (error) {
      signal.throwIfAborted();
      failed(video.videoId, part === 'save' && (error as { status?: number })?.status === 409 ? 'conflict' : part);
    }
    report(1);
  }
  return videos.length;
};

export { checkArchive, checkVideoFile, planArchive, needsDuration, needsFingerprint, type Plan, type Part };
