import { CHUNK, WRAPPED, STRIDE, bytes, concat, layout, decryptChunk, unwrapFile } from './crypto';
import { request } from './api';
import { range } from './byteRange';
import { offlineManifest, offlinePacket, type OfflineManifest } from './cache';
import { TRANSFER_CHUNKS, transferEnd } from './transferSizing';
import { DownloadError } from './downloadErrors';
import type { Keys, Video } from './types';

const cipherRange = function (from: number, to: number, size: number) {
  const info = layout(size);
  if (from < 0 || to < from || to >= info.length) throw new RangeError('range');
  return {
    first: Math.floor(from / CHUNK),
    last: Math.floor(to / CHUNK),
    from: WRAPPED + Math.floor(from / CHUNK) * STRIDE,
    to: Math.min(size - 1, WRAPPED + (Math.floor(to / CHUNK) + 1) * STRIDE - 1)
  };
};

const remoteCipher = async function (video: Video, signal?: AbortSignal) {
  const path = `/api/video/file/${encodeURIComponent(video.videoId)}`;
  const head = await request(path, { method: 'HEAD', signal }),
    size = Number(head.headers.get('Content-Length'));
  layout(size);

  const initialTransferId = head.headers.get('X-Video-Transfer');
  if (!initialTransferId) throw new Error('transfer');
  let transferId = initialTransferId;

  const read = async function (from: number, to: number, signal?: AbortSignal) {
    let response: Response;
    try {
      response = await request(path, { signal, headers: { Range: `bytes=${from}-${to}`, 'X-Video-Transfer': transferId } });
    } catch (error) {
      throw new DownloadError('request', 'network', error);
    }
    if (response.status !== 206 || response.headers.get('Content-Range') !== `bytes ${from}-${to}/${size}`) throw new DownloadError('response', 'range');
    let data: ReturnType<typeof bytes>;
    try {
      data = bytes(await response.arrayBuffer());
    } catch (error) {
      throw new DownloadError('response', 'network', error);
    }
    if (data.length !== to - from + 1) throw new DownloadError('response', 'length');
    return data;
  };

  return {
    size,
    read,
    /** Rechecks the session and video, renews session expiry and authorizes subsequent download ranges. */
    async renewTransfer() {
      const response = await request(path, { method: 'HEAD' });
      const next = response.headers.get('X-Video-Transfer');
      if (!next || Number(response.headers.get('Content-Length')) !== size) throw new Error('transfer');
      transferId = next;
    }
  };
};

const localCipher = function (namespace: string, manifest: OfflineManifest) {
  const block = TRANSFER_CHUNKS * STRIDE;
  return {
    size: manifest.size,
    renewTransfer: async () => {},

    async read(from: number, to: number, signal?: AbortSignal) {
      if (from === 0 && to === WRAPPED - 1) return manifest.header;
      const data = new Uint8Array(to - from + 1);
      for (let cursor = from; cursor <= to; ) {
        signal?.throwIfAborted();
        const index = Math.floor((cursor - WRAPPED) / block);
        const part = await offlinePacket(namespace, manifest, index);
        const offset = (cursor - WRAPPED) % block;
        const count = Math.min(part.length - offset, to - cursor + 1);
        if (count <= 0) throw new DownloadError('response', 'length');
        data.set(part.subarray(offset, offset + count), cursor - from);
        cursor += count;
      }
      return data;
    }
  };
};

const openMedia = async function (video: Video, keys: Keys, namespace?: string, signal?: AbortSignal) {
  const cached = namespace ? await offlineManifest(namespace, video) : undefined;
  const { size, read, renewTransfer } = cached && namespace ? localCipher(namespace, cached) : await remoteCipher(video, signal);
  const info = layout(size);
  const fileKey = await unwrapFile(await read(0, WRAPPED - 1, signal), keys);
  const streams = new Map<string, { controller: AbortController; pending?: { from: number; to: number; data: Promise<Uint8Array> } }>();

  const cancel = function (streamId: string) {
    streams.get(streamId)?.controller.abort();
    streams.delete(streamId);
  };

  return {
    cancel,

    renewTransfer,

    dispose() {
      for (const id of streams.keys()) cancel(id);
    },

    size: info.length,
    mime: video.videoMimeType,

    async read(from: number, to: number, streamId?: string, end = to) {
      const r = cipherRange(from, to, size);
      let stream = streamId ? streams.get(streamId) : undefined;
      if (streamId && !stream) {
        if (streams.size >= 4) cancel(streams.keys().next().value!);
        stream = { controller: new AbortController() };
        streams.set(streamId, stream);
      }
      const pending = stream?.pending;
      if (stream) stream.pending = undefined;
      const data = await (pending?.from === r.from && pending.to === r.to ? pending.data : read(r.from, r.to, stream?.controller.signal ?? signal));
      stream?.controller.signal.throwIfAborted();
      // Fetch exactly one aligned block ahead while the current block is being decrypted/consumed.
      if (stream && to < end) {
        const next = cipherRange(to + 1, transferEnd(to + 1, end), size);
        const data = read(next.from, next.to, stream.controller.signal);
        void data.catch(() => {});
        stream.pending = { from: next.from, to: next.to, data };
      }
      const parts: Uint8Array[] = [];
      for (let i = r.first; i <= r.last; i++) {
        stream?.controller.signal.throwIfAborted();
        const offset = (i - r.first) * STRIDE;
        try {
          parts.push(await decryptChunk(data.subarray(offset, Math.min(data.length, offset + STRIDE)), fileKey, 'video', `${video.videoId}.video`, i, info.count));
        } catch (error) {
          throw new DownloadError('decryption', 'decryption', error);
        }
      }
      stream?.controller.signal.throwIfAborted();
      return concat(...parts).slice(from - r.first * CHUNK, to - r.first * CHUNK + 1);
    }
  };
};

export { remoteCipher, range, cipherRange, openMedia };
