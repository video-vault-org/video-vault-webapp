import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mediaUrl, clearMedia, installMediaBridge, startDownload, cancelDownload, downloadSnapshot } from '../lib/mediaBridge';
import { openMedia } from '../lib/ranges';
import { DownloadError } from '../lib/downloadErrors';
import { errorText } from '../lib/ui';
import type { Keys, PlainVideo } from '../lib/types';

type Port = {
  onmessage: ((event: { data: unknown }) => void) | null;
  onmessageerror: (() => void) | null;
  close: ReturnType<typeof vi.fn>;
};

type Channel = { port1: Port; port2: object };

vi.mock('../lib/ranges', () => ({ openMedia: vi.fn() }));

const video = { videoId: 'v1', title: 'private-title', plainTitle: 'My video', videoMimeType: 'video/mp4' } as PlainVideo;
const keys = { encryption: { secret: 'private-key' } } as unknown as Keys;
let channels: Channel[];
let controller: { state: string; postMessage: ReturnType<typeof vi.fn> } | null;
let worker: NonNullable<typeof controller>;
let service: {
  ready: Promise<unknown>;
  readonly controller: typeof controller;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
};
let listeners: Map<string, () => void>;

beforeEach(() => {
  vi.clearAllMocks();
  channels = [];
  listeners = new Map();
  worker = { state: 'activated', postMessage: vi.fn(() => channels.at(-1)?.port1.onmessage?.({ data: 'owner' })) };
  controller = worker;
  service = {
    ready: Promise.resolve({ active: worker }),
    get controller() {
      return controller;
    },
    addEventListener: vi.fn((type: string, listener: () => void) => listeners.set(type, listener)),
    removeEventListener: vi.fn((type: string) => listeners.delete(type))
  };
  vi.stubGlobal('navigator', { serviceWorker: service });
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal(
    'MessageChannel',
    class {
      port1: Port = { onmessage: null, onmessageerror: null, close: vi.fn() };
      port2 = {};
      constructor() {
        channels.push(this);
      }
    }
  );
  vi.mocked(openMedia).mockResolvedValue({ size: 100, mime: 'video/mp4', renewTransfer: vi.fn().mockResolvedValue(undefined), read: vi.fn(), cancel: vi.fn(), dispose: vi.fn() });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  clearMedia();
  vi.useRealTimers();
});

test('prepares media only after the worker handshake and clears all preparation timers', async () => {
  vi.useFakeTimers();
  const result = await mediaUrl(video, keys);
  expect(result.url).toMatch(/^\/__media\/[^/]+\/v1\/owner$/);
  expect(openMedia).toHaveBeenCalledExactlyOnceWith(video, keys, undefined);
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'vault:client' }, [channels[0].port2]);
  expect(channels[0].port1.close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(1);
  expect(console.error).not.toHaveBeenCalled();
  result.dispose();
});

test('requests takeover from an active worker before opening a file on an uncontrolled page', async () => {
  vi.useFakeTimers();
  controller = null;
  worker.postMessage.mockImplementation((message: { type: string }) => {
    if (message.type === 'vault:claim') {
      expect(openMedia).not.toHaveBeenCalled();
      expect(listeners.has('controllerchange')).toBe(true);
      listeners.get('controllerchange')!();
      expect(openMedia).not.toHaveBeenCalled();
      controller = worker;
      listeners.get('controllerchange')!();
    } else channels.at(-1)!.port1.onmessage!({ data: 'owner' });
  });
  const result = await mediaUrl(video, keys);
  expect(worker.postMessage.mock.calls.map(([message]) => message.type)).toEqual(['vault:claim', 'vault:client']);
  expect(openMedia).toHaveBeenCalledOnce();
  expect(listeners.has('controllerchange')).toBe(false);
  expect(vi.getTimerCount()).toBe(1);
  result.dispose();
});

test.each(['worker-ready', 'worker-control', 'worker-client'])('reports the failing preparation step %s without requesting video data', async (stage) => {
  vi.useFakeTimers();
  if (stage === 'worker-ready') service.ready = new Promise(() => {});
  if (stage === 'worker-control') {
    controller = null;
    worker.postMessage.mockImplementation(() => {});
  }
  if (stage === 'worker-client') worker.postMessage.mockImplementation(() => {});
  // noinspection JSVoidFunctionReturnValueUsed it's not void, it's promise void
  const result = expect(mediaUrl(video, keys)).rejects.toThrow(stage);
  await vi.advanceTimersByTimeAsync(10000);
  await result;
  expect(openMedia).not.toHaveBeenCalled();
  expect(console.error).toHaveBeenCalledWith('Video preparation failed', expect.objectContaining({ stage, message: stage }));
  expect(listeners.has('controllerchange')).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toMatch(/private-key|private-title/);
});

test.each([null, '', { invalid: true }])('rejects invalid worker replies before reading the file (%j)', async (data) => {
  worker.postMessage.mockImplementation(() => channels.at(-1)!.port1.onmessage!({ data }));
  await expect(mediaUrl(video, keys)).rejects.toThrow('worker-client');
  expect(openMedia).not.toHaveBeenCalled();
  expect(channels[0].port1.close).toHaveBeenCalledOnce();
});

test('reports file-open failures separately and preserves the original exception', async () => {
  const error = new TypeError('Network unavailable');
  vi.mocked(openMedia).mockRejectedValueOnce(error);
  await expect(mediaUrl(video, keys)).rejects.toBe(error);
  expect(console.error).toHaveBeenCalledWith('Video preparation failed', expect.objectContaining({ stage: 'file-open', name: 'TypeError' }));
});

test.each(['de', 'en'])('provides specific service worker messages in %s', (language) => {
  for (const stage of ['worker-ready', 'worker-control', 'worker-client']) {
    const message = errorText(new Error(stage), (de, en) => (language === 'de' ? de : en));
    expect(message).toMatch(/service worker/i);
    expect(message).not.toMatch(/Vorgang fehlgeschlagen|Operation failed/);
  }
});

const workerMessage = function (data: unknown, ports: unknown[] = []) {
  return (listeners.get('message') as unknown as (event: unknown) => Promise<void>)({ data, ports, source: worker });
};

test('closing the overlay cancels its download, releases the reader and rejects subsequent reads', async () => {
  const cleanup = installMediaBridge();
  const reader = { size: 100, mime: 'video/mp4', renewTransfer: vi.fn().mockResolvedValue(undefined), read: vi.fn(async () => new Uint8Array(100)), cancel: vi.fn(), dispose: vi.fn() };
  vi.mocked(openMedia).mockResolvedValueOnce(reader);
  const view = await mediaUrl(video, keys);
  await startDownload(view.url);
  const job = downloadSnapshot()[0];
  const port = { postMessage: vi.fn() };
  await workerMessage({ type: 'vault:range', url: new URL(view.url + '?download=' + job.id, location.origin).href, from: 0, to: 99, end: 99, streamId: 'download-stream' }, [port]);
  expect(reader.read).toHaveBeenCalledWith(0, 99, 'download-stream', 99);
  expect(port.postMessage).toHaveBeenCalledWith({ data: expect.any(Uint8Array) }, expect.any(Array));
  view.dispose();
  expect(downloadSnapshot()[0]).toMatchObject({ status: 'cancelled', reason: 'overlay-closed' });
  expect(reader.cancel).toHaveBeenCalledWith('download-stream');
  expect(reader.dispose).toHaveBeenCalledOnce();
  expect(worker.postMessage).toHaveBeenCalledWith({ type: 'vault:abort-download', downloadId: job.id });
  expect(document.querySelector('iframe')).toBeNull();
  await workerMessage({ type: 'vault:range', url: new URL(view.url + '?download=' + job.id, location.origin).href, from: 0, to: 99, streamId: 'late-read' }, [port]);
  expect(port.postMessage).toHaveBeenLastCalledWith({ error: true, reason: 'Error' });
  expect(reader.read).toHaveBeenCalledOnce();
  await workerMessage({ type: 'vault:download', downloadId: job.id, status: 'complete', received: 100, total: 100 });
  expect(downloadSnapshot()[0].status).toBe('cancelled');
  expect(console.error).not.toHaveBeenCalled();
  cleanup();
});

test('opening another video cancels the previous download and disposes its reader', async () => {
  const cleanup = installMediaBridge();
  const reader = { size: 100, mime: 'video/mp4', renewTransfer: vi.fn().mockResolvedValue(undefined), read: vi.fn(), cancel: vi.fn(), dispose: vi.fn() };
  vi.mocked(openMedia).mockResolvedValueOnce(reader);
  const first = await mediaUrl(video, keys);
  await startDownload(first.url);
  const second = await mediaUrl({ ...video, videoId: 'v2' }, keys);
  expect(downloadSnapshot()[0]).toMatchObject({ status: 'cancelled', reason: 'replaced' });
  expect(reader.dispose).toHaveBeenCalled();
  second.dispose();
  cleanup();
});

test('an incomplete completion message becomes an explicit error', async () => {
  const cleanup = installMediaBridge();
  const view = await mediaUrl(video, keys);
  await startDownload(view.url);
  const job = downloadSnapshot()[0];
  await workerMessage({ type: 'vault:download', downloadId: job.id, status: 'complete', received: 12, total: 100 });
  expect(downloadSnapshot()[0].status).toBe('error');
  expect(console.error).toHaveBeenCalledWith('Video download failed', expect.objectContaining({ phase: 'validation', reason: 'length', receivedBytes: 12, expectedBytes: 100 }));
  cleanup();
});

test('heartbeats keep a download alive while its overlay is open without any backend request', async () => {
  vi.useFakeTimers();
  const cleanup = installMediaBridge();
  const view = await mediaUrl(video, keys);
  await startDownload(view.url);
  const job = downloadSnapshot()[0];
  await workerMessage({ type: 'vault:download', downloadId: job.id, status: 'started', received: 0, total: 100 });
  worker.postMessage.mockImplementation((message: { type: string }) => {
    if (message.type === 'vault:heartbeat') channels.at(-1)?.port1.onmessage?.({ data: { downloads: [job.id] } });
  });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(worker.postMessage).toHaveBeenCalledWith({ type: 'vault:heartbeat' }, expect.any(Array));
  expect(downloadSnapshot()[0].status).toBe('streaming');
  cleanup();
  expect(vi.getTimerCount()).toBe(0);
});

test('a missing worker acknowledgement warns and closing the overlay releases the reader', async () => {
  vi.useFakeTimers();
  const cleanup = installMediaBridge();
  const reader = { size: 100, mime: 'video/mp4', renewTransfer: vi.fn().mockResolvedValue(undefined), read: vi.fn(), cancel: vi.fn(), dispose: vi.fn() };
  vi.mocked(openMedia).mockResolvedValueOnce(reader);
  const view = await mediaUrl(video, keys);
  await startDownload(view.url);
  worker.postMessage.mockImplementation(() => {});
  await vi.advanceTimersByTimeAsync(15_000);
  expect(downloadSnapshot()[0]).toMatchObject({ status: 'error', reason: 'worker-unavailable' });
  expect(console.error).toHaveBeenCalledExactlyOnceWith('Video download failed', expect.objectContaining({ phase: 'worker', reason: 'worker-unavailable', receivedBytes: 0, expectedBytes: 100 }));
  expect(reader.dispose).not.toHaveBeenCalled();
  view.dispose();
  expect(reader.dispose).toHaveBeenCalledOnce();
  expect(document.querySelector('iframe')).toBeNull();
  cleanup();
  expect(vi.getTimerCount()).toBe(0);
});

test('locking releases the reader and clears the plaintext title while preserving an interruption warning', async () => {
  const cleanup = installMediaBridge();
  const reader = { size: 100, mime: 'video/mp4', renewTransfer: vi.fn().mockResolvedValue(undefined), read: vi.fn(), cancel: vi.fn(), dispose: vi.fn() };
  vi.mocked(openMedia).mockResolvedValueOnce(reader);
  const view = await mediaUrl(video, keys);
  await startDownload(view.url);
  clearMedia();
  expect(downloadSnapshot()[0]).toMatchObject({ title: '', mediaId: '', total: 0, received: 0, status: 'error', reason: 'locked' });
  expect(reader.dispose).toHaveBeenCalledOnce();
  expect(document.querySelector('iframe')).toBeNull();
  cleanup();
});

test('an unexpected worker takeover cancels the download and releases its reader', async () => {
  const cleanup = installMediaBridge();
  const reader = { size: 100, mime: 'video/mp4', renewTransfer: vi.fn().mockResolvedValue(undefined), read: vi.fn(), cancel: vi.fn(), dispose: vi.fn() };
  vi.mocked(openMedia).mockResolvedValueOnce(reader);
  const view = await mediaUrl(video, keys);
  await startDownload(view.url);
  listeners.get('controllerchange')!();
  expect(downloadSnapshot()[0]).toMatchObject({ status: 'error', reason: 'worker-changed' });
  expect(console.error).toHaveBeenCalledExactlyOnceWith('Video download failed', expect.objectContaining({ phase: 'worker', reason: 'worker-changed', receivedBytes: 0, expectedBytes: 100 }));
  expect(reader.dispose).toHaveBeenCalledOnce();
  cleanup();
});


test.each([503, 401])('logs request failures once with HTTP status %s and counters, without private data', async (status) => {
  const cleanup = installMediaBridge();
  const cause = Object.assign(new TypeError('private-key private-password private-title https://secret.invalid'), { status, body: 'private-content' });
  const reader = { size: 100, mime: 'video/mp4', renewTransfer: vi.fn().mockResolvedValue(undefined), read: vi.fn(async () => {
    if (status === 401) clearMedia();
    throw new DownloadError('request', 'network', cause);
  }), cancel: vi.fn(), dispose: vi.fn() };
  vi.mocked(openMedia).mockResolvedValueOnce(reader);
  const view = await mediaUrl(video, keys);
  await startDownload(view.url);
  const job = downloadSnapshot()[0];
  await workerMessage({ type: 'vault:download', downloadId: job.id, status: 'progress', received: 25, total: 100 });
  const port = { postMessage: vi.fn() };
  await workerMessage({ type: 'vault:range', url: new URL(view.url + '?download=' + job.id, location.origin).href, from: 25, to: 99, streamId: 'failed' }, [port]);
  await workerMessage({ type: 'vault:download', downloadId: job.id, status: 'error', reason: 'DownloadError', received: 25, total: 100 });
  expect(console.error).toHaveBeenCalledExactlyOnceWith('Video download failed', { phase: 'request', reason: 'http', errorName: 'TypeError', httpStatus: status, receivedBytes: 25, expectedBytes: 100 });
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toMatch(/private-|secret.invalid|My video|v1|owner/);
  cleanup();
});

test('logs a decryption failure with a safe error name instead of its message or stack', async () => {
  const cleanup = installMediaBridge();
  vi.mocked(openMedia).mockResolvedValueOnce({ size: 100, mime: 'video/mp4', renewTransfer: vi.fn().mockResolvedValue(undefined), read: vi.fn().mockRejectedValue(new DownloadError('decryption', 'decryption', new DOMException('private plaintext and keys', 'OperationError'))), cancel: vi.fn(), dispose: vi.fn() });
  const view = await mediaUrl(video, keys);
  await startDownload(view.url);
  const job = downloadSnapshot()[0];
  await workerMessage({ type: 'vault:range', url: new URL(view.url + '?download=' + job.id, location.origin).href, from: 0, to: 99, streamId: 'failed' }, [{ postMessage: vi.fn() }]);
  expect(console.error).toHaveBeenCalledExactlyOnceWith('Video download failed', { phase: 'decryption', reason: 'decryption', errorName: 'OperationError', receivedBytes: 0, expectedBytes: 100 });
  cleanup();
});


test('renews authorization before each download and waits before navigating the download frame', async () => {
  const cleanup = installMediaBridge();
  const renewTransfer = vi.fn().mockResolvedValue(undefined);
  vi.mocked(openMedia).mockResolvedValueOnce({ size: 100, mime: 'video/mp4', renewTransfer, read: vi.fn(), cancel: vi.fn(), dispose: vi.fn() });
  const view = await mediaUrl(video, keys);
  let release!: () => void;
  renewTransfer.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
  const starting = startDownload(view.url);
  expect(downloadSnapshot()[0].status).toBe('starting');
  expect(document.querySelector('iframe')).toBeNull();
  await expect(startDownload(view.url)).rejects.toThrow('download-unavailable');
  release();
  await starting;
  expect(document.querySelector('iframe')?.src).toContain('download=');
  await workerMessage({ type: 'vault:download', downloadId: downloadSnapshot()[0].id, status: 'complete', received: 100, total: 100 });
  await startDownload(view.url);
  expect(renewTransfer).toHaveBeenCalledTimes(2);
  cleanup();
});

test('rejects failed authorization without starting a download and reports a safe diagnostic', async () => {
  const cause = Object.assign(new Error('private credentials'), { status: 401 });
  vi.mocked(openMedia).mockResolvedValueOnce({ size: 100, mime: 'video/mp4', renewTransfer: vi.fn().mockRejectedValue(cause), read: vi.fn(), cancel: vi.fn(), dispose: vi.fn() });
  const view = await mediaUrl(video, keys);
  await expect(startDownload(view.url)).rejects.toBe(cause);
  expect(document.querySelector('iframe')).toBeNull();
  expect(downloadSnapshot()[0].status).toBe('error');
  expect(console.error).toHaveBeenCalledExactlyOnceWith('Video download failed', expect.objectContaining({ phase: 'request', httpStatus: 401 }));
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('private credentials');
});

test('closing the overlay during authorization prevents a late download start', async () => {
  let release!: () => void;
  vi.mocked(openMedia).mockResolvedValueOnce({ size: 100, mime: 'video/mp4', renewTransfer: vi.fn(() => new Promise<void>((resolve) => { release = resolve; })), read: vi.fn(), cancel: vi.fn(), dispose: vi.fn() });
  const view = await mediaUrl(video, keys);
  const starting = startDownload(view.url);
  view.dispose();
  release();
  await starting;
  expect(document.querySelector('iframe')).toBeNull();
  expect(downloadSnapshot()[0]).toMatchObject({ status: 'cancelled', reason: 'overlay-closed' });
});

test('holds the cross-tab download lock from renewal until cancellation and rebinds an idle player', async () => {
  const cleanup = installMediaBridge();
  const view = await mediaUrl(video, keys);
  controller = { state: 'activated', postMessage: vi.fn() };
  listeners.get('controllerchange')!();
  let held: Promise<void> | undefined;
  const request = vi.fn((_key, _options, callback) => {
    held = callback();
    return held;
  });
  Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
  await startDownload(view.url);
  expect(request).toHaveBeenCalledWith('vault:downloads', { mode: 'shared' }, expect.any(Function));
  const released = vi.fn();
  void held!.then(released);
  await Promise.resolve();
  expect(released).not.toHaveBeenCalled();
  cancelDownload(downloadSnapshot()[0].id);
  await held;
  expect(controller.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'vault:abort-download' }));
  expect(released).toHaveBeenCalledOnce();
  cleanup();
});
