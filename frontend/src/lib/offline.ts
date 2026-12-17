import { request } from './api';
import { writeOffline, type OfflineManifest } from './cache';
import {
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
import { cipherRange, openMedia, remoteCipher } from './ranges';
import { TRANSFER_CHUNKS } from './transferSizing';
import type { CommentDto, Keys, Video } from './types';

type Part = 'metadata' | 'thumbnail' | 'comments' | 'video' | 'duration' | 'save' | 'conflict';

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
  consume?: (data: Uint8Array) => Promise<void>
) {
  const { size, read } = await remoteCipher(video, signal);
  const { count } = layout(size);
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
        if (consume) await consume(plain);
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

const probeLimit = 8 * 1024 ** 2;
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
        layout(size);
        const entire = selection.full || (selection.fingerprint && needsFingerprint(video));
        if (entire) plan.bytes += size;
        if (selection.duration && needsDuration(video) && (!entire || size > probeLimit))
          plan.extra += Math.min(size, probeLimit);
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

/** Keep only the opening bytes from a full pass. Other MediaInfo seeks use authenticated, bounded ranges. */
const durationOf = async function (
  video: Video,
  keys: Keys,
  signal: AbortSignal,
  prefix: Uint8Array,
  length: number | undefined,
  videoNumber: number
) {
  let source: Awaited<ReturnType<typeof openMedia>> | undefined;
  let remaining = probeLimit - WRAPPED;
  let stage = 'open-media';
  let requestedRange: { from: number; to: number } | undefined;
  try {
    const size = length ?? (source = await openMedia(video, keys, undefined, signal)).size;
    if (!prefix.length && encryptedFileSize(size) <= probeLimit && source) {
      stage = 'read-video';
      requestedRange = { from: 0, to: size - 1 };
      prefix = await source.read(0, size - 1);
    }
    stage = 'load-mediainfo';
    const { inspectSource } = await import('./compatibility');
    stage = 'analyze';
    const report = await inspectSource(size, async (count, offset) => {
      signal.throwIfAborted();
      const end = Math.min(offset + count, size);
      if (end <= prefix.length) return prefix.slice(offset, end);
      requestedRange = { from: offset, to: end - 1 };
      stage = 'open-media';
      source ??= await openMedia(video, keys, undefined, signal);
      stage = 'size-mismatch';
      if (source.size !== size) throw new Error('size');
      stage = 'calculate-range';
      const r = cipherRange(offset, end - 1, encryptedFileSize(size));
      remaining -= r.to - r.from + 1;
      stage = 'probe-limit';
      if (remaining < 0) throw new Error('probe limit');
      stage = 'read-video';
      const data = await source.read(offset, end - 1);
      stage = 'analyze';
      return data;
    });
    stage = 'invalid-duration';
    if (!report.duration || !Number.isFinite(report.duration) || report.duration <= 0) throw new Error('duration');
    return report.duration;
  } catch (error) {
    if (!signal.aborted) {
      const details = mediaErrorDetails(error);
      console.error('Video duration analysis failed', {
        videoNumber,
        stage,
        ...details,
        ...(error instanceof DownloadError ? { phase: error.phase, reason: details.httpStatus ? 'http' : error.reason } : {}),
        fileBytes: length ?? source?.size,
        prefixBytes: prefix.length,
        ...(stage === 'read-video' || stage === 'calculate-range' || stage === 'probe-limit' ? { requestedRange } : {}),
        ...(stage === 'probe-limit' ? { probeLimitBytes: probeLimit, excessBytes: -remaining } : {})
      });
    }
    throw error;
  } finally {
    source?.dispose();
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
        if (duration) prefix = new Uint8Array(probeLimit);
        const file = await checkVideoFile(video, keys, signal, report, undefined, async (data) => {
          if (fingerprint) await fingerprint.add(data);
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
          meta.__duration = await durationOf(video, keys, signal, prefix, length, index + 1);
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
