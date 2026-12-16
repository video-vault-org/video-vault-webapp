// @vitest-environment node
import { expect, test, vi } from 'vitest';
import { ApiError, request } from '../lib/api';
import { get, put } from '../lib/cache';
import { CHUNK, STRIDE, WRAPPED, createKeys, decrypt, unbase64, encryptedFileSize, sign, verify } from '../lib/crypto';
import { encryptionPackets } from '../lib/encryptionPackets';
import { beginUpload, fingerprint, forgetUpload } from '../lib/uploadResume';
import { DuplicateVideo, mediaMetadata, uploadMedia } from '../lib/videoUpload';
import { assess } from '../lib/compatibility';
import { video } from './fixtures';

vi.mock('../lib/api', async (original) => ({ ...(await original<typeof import('../lib/api')>()), request: vi.fn() }));

const start = () => Response.json({ uploadId: crypto.randomUUID(), maxPartBytes: STRIDE * 2 });

test('reselects identical bytes, reopens the authenticated checkpoint and decrypts the combined upload', async () => {
  const keys = await createKeys();
  const file = new File([new Uint8Array(CHUNK * 4 + 19).map((_, i) => i % 251)], 'test.mp4');
  const signal = new AbortController().signal;
  const hash = await fingerprint(file, keys, signal);
  const files = [{ kind: 'video' as const, fingerprint: hash, size: encryptedFileSize(file.size) }];
  vi.mocked(request).mockResolvedValueOnce(start());
  const first = await beginUpload('account1:', 'v1', files, keys, signal);
  const wrapped = unbase64(first.wrapped.video!);
  expect(wrapped).toHaveLength(40);
  const packets = encryptionPackets(file, 'video', 'v1.video', keys.encryption, first.maxPartBytes, {
    wrapped,
    offset: 0
  });
  const firstPacket = (await packets.next()).value as Uint8Array<ArrayBuffer>;
  expect(firstPacket.length).toEqual(WRAPPED + STRIDE);
  expect(firstPacket.slice(0, WRAPPED)).toEqual(wrapped);
  await packets.return(undefined);
  vi.mocked(request).mockResolvedValueOnce(
    Response.json({ video: firstPacket.length, thumbnail: 0, maxPartBytes: STRIDE * 2 })
  );
  const again = await beginUpload('account1:', 'v1', files, keys, signal);
  expect(request).toHaveBeenLastCalledWith(`/api/video/upload/v1/${first.uploadId}/resume`, { method: 'POST', signal });
  expect(again.wrapped).toEqual(first.wrapped);
  const parts = [firstPacket];
  for await (const packet of encryptionPackets(file, 'video', 'v1.video', keys.encryption, again.maxPartBytes, {
    wrapped: unbase64(again.wrapped.video!),
    offset: again.offsets.video
  }))
    parts.push(packet);
  const encrypted = new Blob(parts);
  expect(encrypted.size).toEqual(files[0].size);
  const restored = await decrypt(encrypted, 'video', 'v1.video', keys);
  expect(Buffer.from(await restored.arrayBuffer()).equals(Buffer.from(await file.arrayBuffer()))).toBe(true);
  await expect(
    encryptionPackets(file, 'video', 'v1.video', keys.encryption, first.maxPartBytes, {
      wrapped,
      offset: firstPacket.length - 1
    }).next()
  ).rejects.toThrow();
  vi.mocked(request).mockResolvedValueOnce(new Response(null, { status: 204 }));
  await forgetUpload(again);
  expect(await get(first.checkpoint)).toBeUndefined();
});

test('rejects altered checkpoint data and creates fresh keys when the server no longer has the partial file', async () => {
  const keys = await createKeys();
  const signal = new AbortController().signal;
  const files = [{ kind: 'video' as const, fingerprint: 'hash', size: 80 }];
  vi.mocked(request)
    .mockResolvedValueOnce(start())
    .mockResolvedValueOnce(start())
    .mockRejectedValueOnce(new ApiError(404))
    .mockResolvedValueOnce(start());
  const initial = await beginUpload('account2:', undefined, files, keys, signal);
  const saved = await get<{ data: { videoId: string }; mac: string }>(initial.checkpoint);
  saved!.data.videoId = 'other';
  await put(initial.checkpoint, saved);
  const clean = await beginUpload('account2:', undefined, files, keys, signal);
  expect(clean.videoId).not.toBe('other');
  expect(clean.uploadId).not.toBe(initial.uploadId);
  const restarted = await beginUpload('account2:', undefined, files, keys, signal);
  expect(restarted.wrapped).not.toEqual(clean.wrapped);
});

test('detects duplicates by content under one key before starting the upload and authenticates duration and fingerprint', async () => {
  const keys = await createKeys();
  const signal = new AbortController().signal;
  const file = new File(['abc'], 'one.mp4');
  const hash = await fingerprint(file, keys, signal);
  expect(await fingerprint(new File(['abc'], 'renamed.mp4'), keys, signal)).toBe(hash);
  expect(await fingerprint(new Blob(['abd']), keys, signal)).not.toBe(hash);
  expect(await fingerprint(file, await createKeys(), signal)).not.toBe(hash);
  const report = assess([{ '@type': 'General', Duration: '12.3' }]);
  const meta = mediaMetadata(video.meta, hash, report);
  expect(meta).toEqual({ ...video.meta, __fingerprint: hash, __duration: 12.3 });
  expect(mediaMetadata(meta, hash)).not.toHaveProperty('__duration');
  const duplicate = { ...video, meta };
  duplicate.hmac = await sign(duplicate, keys);
  await expect(verify({ ...duplicate, meta: { ...meta, __duration: 3 } }, keys)).rejects.toThrow('integrity');
  const onProgress = vi.fn();
  const input = { namespace: 'account3:', keys, signal, videos: [duplicate], onProgress };
  vi.mocked(request).mockClear();
  await expect(uploadMedia([{ kind: 'video', file }], input)).rejects.toBeInstanceOf(DuplicateVideo);
  expect(request).not.toHaveBeenCalled();
  const confirmDuplicate = vi.fn(() => false);
  await expect(uploadMedia([{ kind: 'video', file }], { ...input, confirmDuplicate })).rejects.toBeInstanceOf(
    DuplicateVideo
  );
  expect(confirmDuplicate).toHaveBeenCalledWith(video.plainTitle);
  expect(request).not.toHaveBeenCalled();
});
