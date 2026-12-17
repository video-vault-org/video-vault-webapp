// @vitest-environment node
import { beforeEach, expect, test, vi } from 'vitest';
import { request } from '../lib/api';
import { createKeys, encrypt, encryptText, sign, STRIDE, WRAPPED } from '../lib/crypto';
import {
  get,
  saveThumbnail,
  offlineManifest,
  offlinePacket,
  removePrefix,
  saveCatalog,
  storageSummary,
  writeOffline
} from '../lib/cache';
import { fingerprint } from '../lib/uploadResume';
import { checkArchive, checkVideoFile, planArchive } from '../lib/offline';
import { openMedia, range } from '../lib/ranges';
import { TRANSFER_CHUNKS, TRANSFER_PLAINTEXT_BYTES } from '../lib/transferSizing';
import { video as sample } from './fixtures';
import type { Keys, Video } from '../lib/types';

vi.mock('../lib/api', () => ({ request: vi.fn() }));

let keys: Keys;
let video: Video;
let cipher: Uint8Array<ArrayBuffer>;
const namespace = 'test:user:';
const options = { namespace, approve: () => true };
const controller = new AbortController();
const plain = new Uint8Array(TRANSFER_PLAINTEXT_BYTES + 31).fill(25);

beforeEach(async () => {
  vi.mocked(request).mockClear();
  await removePrefix('');
  keys = await createKeys();
  const { plainTitle, plainDescription, ...metadata } = sample;
  video = {
    ...metadata,
    title: await encryptText(plainTitle, 'title', sample.videoId, keys),
    description: await encryptText(plainDescription, 'description', sample.videoId, keys)
  };
  video.hmac = await sign(video, keys);
  await saveCatalog(namespace, { videos: [video], since: '0' }, []);
  cipher = new Uint8Array(await (await encrypt(new Blob([plain]), 'video', 'v1.video', keys)).arrayBuffer());
  vi.mocked(request).mockImplementation(async (path, init) => {
    if (path === '/api/video/0') return Response.json([video]);
    if (path.includes('/thumbnail/'))
      return new Response(await encrypt(new Blob(['thumb']), 'thumbnail', 'v1.thumbnail', keys));
    if (path.includes('/comments/')) return Response.json({ comments: [], cursor: '' });
    if (init?.method === 'HEAD')
      return new Response(null, { headers: { 'Content-Length': String(cipher.length), 'X-Video-Transfer': 'test' } });
    const [from, to] = range(new Headers(init?.headers).get('Range'), cipher.length);
    return new Response(cipher.slice(from, to + 1), {
      status: 206,
      headers: { 'Content-Range': `bytes ${from}-${to}/${cipher.length}` }
    });
  });
});

test('saves only verified encrypted packets and reads across packet boundaries without network access', async () => {
  const progress = vi.fn();
  await checkVideoFile(video, keys, controller.signal, progress, options);
  expect(progress).toHaveBeenLastCalledWith(1);
  const manifest = (await offlineManifest(namespace, video))!;
  expect(manifest.size).toEqual(cipher.length);
  expect(await offlineManifest('test:other:', video)).toBeUndefined();
  expect(await offlineManifest(namespace, { ...video, hmac: 'changed' })).toBeUndefined();
  expect(await offlinePacket(namespace, manifest, 1)).toEqual(cipher.slice(WRAPPED + TRANSFER_CHUNKS * STRIDE));
  expect((await storageSummary(namespace)).videos).toHaveLength(1);
  vi.mocked(request).mockClear().mockRejectedValue(new Error('offline'));
  const player = await openMedia(video, keys, namespace);
  const start = TRANSFER_PLAINTEXT_BYTES - 15;
  await player.renewTransfer();
  expect(await player.read(start, plain.length - 1)).toEqual(plain.slice(start));
  expect(request).not.toHaveBeenCalled();
  await writeOffline(namespace, manifest, 'remove');
  expect(await offlineManifest(namespace, video)).toBeUndefined();
  await expect(offlinePacket(namespace, manifest, 0)).rejects.toThrow('offline-packet');
});

test('never publishes a corrupted or cancelled film and rejects stale writes after deletion', async () => {
  const abort = new AbortController();
  await expect(checkVideoFile(video, keys, abort.signal, () => abort.abort(), options)).rejects.toMatchObject({
    name: 'AbortError'
  });
  expect(await offlineManifest(namespace, video)).toBeUndefined();
  cipher[cipher.length - 1] ^= 1;
  await expect(checkVideoFile(video, keys, controller.signal, vi.fn(), options)).rejects.toThrow();
  expect(await offlineManifest(namespace, video)).toBeUndefined();
  cipher[cipher.length - 1] ^= 1;
  await checkVideoFile(video, keys, controller.signal, vi.fn(), options);
  const manifest = (await offlineManifest(namespace, video))!;
  await saveCatalog(namespace, { videos: [], since: '1' }, [video.videoId]);
  expect(await offlineManifest(namespace, video)).toBeUndefined();
  await expect(writeOffline(namespace, manifest, 'finish')).rejects.toThrow('offline-version');
  await expect(offlinePacket(namespace, manifest, 0)).rejects.toThrow('offline-packet');
});

test('reports server corruption independently of previously saved offline files', async () => {
  const failed = vi.fn();
  const progress = vi.fn();
  expect(await checkArchive(keys, controller.signal, progress, failed)).toBe(1);
  expect(failed).not.toHaveBeenCalled();
  expect(progress).toHaveBeenLastCalledWith(1);
  cipher[cipher.length - 1] ^= 1;
  await checkArchive(keys, controller.signal, progress, failed);
  expect(failed).toHaveBeenCalledWith(video.videoId, 'video');
  video.recorded = new Date().toISOString();
  await checkArchive(keys, controller.signal, progress, failed);
  expect(failed).toHaveBeenLastCalledWith(video.videoId, 'metadata');
});

test('backfills revisions on first sync, then applies only changed revisions to guard thumbnail writes', async () => {
  const scope = 'old:user:';
  const other = { ...video, videoId: 'v2' };
  const catalog = { videos: [video, other], since: '0' };
  await saveCatalog(scope, catalog, [], []);
  const updated = { ...video, lastModified: '2026-02-20T01:00:00Z' };
  await saveCatalog(scope, { videos: [updated, other], since: '1' }, [], [updated]);
  const thumbnail = new Blob(['encrypted']);
  await saveThumbnail(scope, video.videoId, video.lastModified, thumbnail);
  expect(await get(scope + 'thumb:' + video.videoId)).toBeUndefined();
  await saveThumbnail(scope, updated.videoId, updated.lastModified, thumbnail);
  await saveThumbnail(scope, other.videoId, other.lastModified, thumbnail);
  expect(await get(scope + 'thumb:' + video.videoId)).toHaveProperty('version', updated.lastModified);
  expect(await get(scope + 'thumb:' + other.videoId)).toHaveProperty('version', other.lastModified);
});

test('estimates only missing entries and streams the exact upload fingerprint across transport boundaries', async () => {
  const signal = controller.signal;
  const data = new Uint8Array(4 * 1024 ** 2 + 57);
  data.fill(13, 4096);
  cipher = new Uint8Array(await (await encrypt(new Blob([data]), 'video', 'v1.video', keys)).arrayBuffer());
  vi.mocked(request).mockResolvedValueOnce(
    Response.json([video, { ...video, deleted: true }, { ...video, meta: { __fingerprint: 'known' } }])
  );
  const plan = await planArchive({ full: false, duration: false, fingerprint: true }, signal, vi.fn());
  expect(plan.videos).toEqual([video]);
  expect(plan.bytes).toBe(cipher.length);
  const handler = vi.mocked(request).getMockImplementation()!;
  const expected = await fingerprint(new Blob([data]), keys, signal);
  let patched;
  vi.mocked(request).mockImplementation(async (path, init) => {
    if (init?.method !== 'PATCH') return handler(path, init);
    patched = JSON.parse(String(init.body));
    return new Response(null, { status: 204 });
  });
  const saved = vi.fn(),
    failed = vi.fn();
  await checkArchive(keys, signal, vi.fn(), failed, { plan, current: vi.fn(), saved });
  expect(failed).not.toHaveBeenCalled();
  expect(saved).toHaveBeenCalledOnce();
  expect(patched).toMatchObject({ metadata: { ...video.meta, __fingerprint: expected }, expectedHmac: video.hmac });
  expect(vi.mocked(request).mock.calls.some(([url]) => url.includes('/thumbnail/') || url.includes('/comments/'))).toBe(
    false
  );
});

test('a concurrent change is reported, broken data is not signed and the next entry is still processed', async () => {
  const handler = vi.mocked(request).getMockImplementation()!;
  const plan = await planArchive({ full: true, duration: false, fingerprint: true }, controller.signal, vi.fn());
  plan.videos.unshift({ ...video, hmac: 'broken' });
  vi.mocked(request).mockImplementation(async (path, init) => {
    if (init?.method === 'PATCH') throw Object.assign(new Error('stale'), { status: 409 });
    return handler(path, init);
  });
  const failed = vi.fn(),
    saved = vi.fn();
  await checkArchive(keys, controller.signal, vi.fn(), failed, { plan, current: vi.fn(), saved });
  expect(failed.mock.calls).toEqual([
    ['v1', 'metadata'],
    ['v1', 'conflict']
  ]);
  expect(saved).not.toHaveBeenCalled();
});

test('cancelling a supplement stops the remaining work before a metadata update', async () => {
  const abort = new AbortController();
  const plan = await planArchive({ full: false, duration: false, fingerprint: true }, abort.signal, vi.fn());
  const saved = vi.fn();
  await expect(
    checkArchive(
      keys,
      abort.signal,
      (fraction) => {
        if (fraction > 0) abort.abort();
      },
      vi.fn(),
      { plan, current: vi.fn(), saved }
    )
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(saved).not.toHaveBeenCalled();
});

test('duration alone preserves an existing fingerprint and estimates only the probe', async () => {
  const { signal } = controller;
  const known = { ...video, meta: { ...video.meta, __fingerprint: 'existing' } };
  known.hmac = await sign(known, keys);
  vi.mocked(request).mockResolvedValueOnce(Response.json([known]));
  const plan = await planArchive({ full: false, duration: true, fingerprint: false }, signal, vi.fn());
  expect(plan.bytes).toBe(0);
  expect(plan.extra).toBe(cipher.length);
  const handler = vi.mocked(request).getMockImplementation()!;
  const failed = vi.fn(),
    saved = vi.fn();
  vi.doMock('../lib/compatibility', () => ({ inspectSource: async () => ({ duration: 123.5 }) }));
  try {
    vi.mocked(request).mockImplementation(async (path, init) => {
      if (init?.method !== 'PATCH') return handler(path, init);
      expect(JSON.parse(String(init.body)).metadata).toEqual({ ...known.meta, __duration: 123.5 });
      return new Response(null, { status: 204 });
    });
    await checkArchive(keys, signal, vi.fn(), failed, { plan, current: vi.fn(), saved });
    expect(failed).not.toHaveBeenCalled();
    expect(saved).toHaveBeenCalledOnce();
  } finally {
    vi.doUnmock('../lib/compatibility');
  }
});

test('reports the failing duration range and HTTP status without logging private data', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const plan = await planArchive({ full: false, duration: true, fingerprint: false }, controller.signal, vi.fn());
  const handler = vi.mocked(request).getMockImplementation()!;
  vi.mocked(request).mockImplementation(async (path, init) => {
    if (new Headers(init?.headers).get('Range')?.startsWith('bytes=40-'))
      throw Object.assign(new Error('private URL and title'), { status: 503, name: 'private name' });
    return handler(path, init);
  });
  const failed = vi.fn(),
    saved = vi.fn();
  await checkArchive(keys, controller.signal, vi.fn(), failed, { plan, current: vi.fn(), saved });
  expect(failed).toHaveBeenCalledWith(video.videoId, 'duration');
  expect(saved).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledExactlyOnceWith('Video duration analysis failed', {
    videoNumber: 1,
    stage: 'read-video',
    phase: 'request',
    reason: 'http',
    httpStatus: 503,
    errorName: 'UnknownError',
    requestedRange: { from: 0, to: plain.length - 1 },
    prefixBytes: 0,
    fileBytes: plain.length
  });
});

test('distinguishes a missing duration from cancellation without logging a cancelled analysis', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const abort = new AbortController();
  const plan = await planArchive({ full: false, duration: true, fingerprint: false }, abort.signal, vi.fn());
  const inspectSource = vi.fn().mockResolvedValueOnce({}).mockImplementationOnce(() => {
    abort.abort();
    abort.signal.throwIfAborted();
  });
  vi.doMock('../lib/compatibility', () => ({ inspectSource }));
  try {
    const run = function () {
      return checkArchive(keys, abort.signal, vi.fn(), vi.fn(), { plan, current: vi.fn(), saved: vi.fn() });
    };

    await run();
    expect(log).toHaveBeenCalledWith('Video duration analysis failed', expect.objectContaining({ stage: 'invalid-duration' }));
    await expect(run()).rejects.toMatchObject({ name: 'AbortError' });
    expect(log).toHaveBeenCalledOnce();
  } finally {
    vi.doUnmock('../lib/compatibility');
  }
});
