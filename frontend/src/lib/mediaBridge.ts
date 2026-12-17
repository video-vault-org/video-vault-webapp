import { mediaLock } from './mediaActivity';
import { openMedia } from './ranges';
import { downloadDiagnostic, type DownloadPhase, type DownloadReason } from './downloadErrors';
import type { Keys, PlainVideo } from './types';

interface DownloadState {
  id: string;
  mediaId: string;
  title: string;
  received: number;
  total: number;
  status: 'starting' | 'streaming' | 'complete' | 'error' | 'cancelled';
  reason?: string;
  startedAt?: number;
}

interface DownloadJob extends DownloadState {
  frame: HTMLIFrameElement;
  worker: ServiceWorker;
  startedAt: number;
  diagnosticLogged?: boolean;
}

interface MediaEntry extends Awaited<ReturnType<typeof openMedia>> {
  title: string;
  overlayOpen: boolean;
  worker: ServiceWorker;
  streams: Map<string, string | undefined>;
}

const media = new Map<string, MediaEntry>();
const downloads = new Map<string, DownloadJob>();
const listeners = new Set<() => void>();
let snapshot: DownloadState[] = [];
let heartbeat: ReturnType<typeof setInterval> | undefined;
let mediaGeneration = 0;

const publish = function () {
  snapshot = [...downloads.values()].map(({ id, mediaId, title, received, total, status, reason, startedAt }) => ({ id, mediaId, title, received, total, status, reason, startedAt }));
  for (const listener of listeners) listener();
};

const downloadSnapshot = function () {
  return snapshot;
};

const subscribeDownloads = function (listener: () => void) {
  listeners.add(listener);
  return function () {
    listeners.delete(listener);
  };
};

const active = function (job: DownloadState) {
  return job.status === 'starting' || job.status === 'streaming';
};

const releaseIfIdle = function (id: string) {
  const item = media.get(id);
  if (item && !item.overlayOpen && ![...downloads.values()].some((job) => job.mediaId === id && active(job))) {
    item.dispose();
    media.delete(id);
  }
  if (!media.size && heartbeat !== undefined) {
    clearInterval(heartbeat);
    heartbeat = undefined;
  }
};

const reportDownloadFailure = function (job: DownloadJob, error: unknown, phase: DownloadPhase, reason: DownloadReason) {
  if (job.diagnosticLogged) return;
  job.diagnosticLogged = true;
  console.error('Video download failed', downloadDiagnostic(error, phase, reason, job.received, job.total));
};

const finishDownload = function (job: DownloadJob, status: DownloadState['status'], reason?: string) {
  if (!active(job)) return;
  if (status === 'error') {
    const category = reason === 'length' || reason === 'range' || reason === 'worker-unavailable' || reason === 'worker-changed' ? reason : reason === 'Client unavailable' ? 'worker-timeout' : 'stream';
    reportDownloadFailure(job, undefined, category === 'length' || category === 'range' ? 'validation' : 'worker', category);
  }
  job.status = status;
  job.reason = reason;
  if (status !== 'complete') {
    try {
      job.worker.postMessage({ type: 'vault:abort-download', downloadId: job.id });
    } catch {
      /* Worker may already be gone. */
    }
    const item = media.get(job.mediaId);
    for (const [streamId, downloadId] of item?.streams ?? []) if (downloadId === job.id) item?.cancel(streamId);
    job.frame.remove();
  }
  publish();
  releaseIfIdle(job.mediaId);
};

const cancelDownload = function (id: string) {
  const job = downloads.get(id);
  if (job) finishDownload(job, 'cancelled', 'user');
};

const dismissDownload = function (id: string) {
  const job = downloads.get(id);
  if (!job || active(job)) return;
  job.frame.remove();
  downloads.delete(id);
  publish();
};

const clearMediaEntries = function (reason: string) {
  for (const job of downloads.values()) if (active(job)) finishDownload(job, 'cancelled', reason);
  for (const item of media.values()) item.dispose();
  media.clear();
  for (const job of downloads.values()) job.frame.remove();
  if (heartbeat !== undefined) clearInterval(heartbeat);
  heartbeat = undefined;
};

/** Heartbeats are local worker messages, never backend requests or session renewals. */
const ensureHeartbeat = function () {
  if (heartbeat !== undefined) return;
  heartbeat = setInterval(() => {
    for (const worker of new Set([...media.values()].map((item) => item.worker))) {
      const channel = new MessageChannel();
      const fail = function () {
        for (const job of downloads.values()) if (job.worker === worker && active(job)) finishDownload(job, 'error', 'worker-unavailable');
      };
      const timer = setTimeout(() => {
        channel.port1.close();
        fail();
      }, 5000);
      channel.port1.onmessage = (event) => {
        clearTimeout(timer);
        channel.port1.close();
        const running = event.data?.downloads;
        if (!Array.isArray(running)) {
          fail();
          return;
        }
        for (const job of downloads.values()) {
          if (job.worker !== worker || !active(job)) continue;
          if ((job.status === 'streaming' && !running.includes(job.id)) || (job.status === 'starting' && Date.now() - job.startedAt > 60_000)) finishDownload(job, 'error', 'worker-unavailable');
        }
      };
      try {
        worker.postMessage({ type: 'vault:heartbeat' }, [channel.port2]);
      } catch {
        clearTimeout(timer);
        channel.port1.close();
        fail();
      }
    }
  }, 10_000);
};

/** Renews server authorization before each native streamed download while its video overlay remains open. */
const launchDownload = async function (url: string) {
  const target = new URL(url, location.origin);
  const mediaId = target.pathname.split('/')[2];
  const item = media.get(mediaId);
  if (!item || !item.overlayOpen || [...downloads.values()].some(active)) throw new Error('download-unavailable');
  for (const job of downloads.values()) job.frame.remove();
  downloads.clear();
  const id = crypto.randomUUID();
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.title = 'VideoVault';
  const job: DownloadJob = { id, mediaId, title: item.title, received: 0, total: item.size, status: 'starting', frame, worker: item.worker, startedAt: Date.now() };
  downloads.set(id, job);
  publish();
  try {
    await item.renewTransfer();
    if (!active(job) || media.get(mediaId) !== item || !item.overlayOpen) return;
    document.body.append(frame);
    target.searchParams.set('download', id);
    frame.src = target.href;
    job.startedAt = Date.now();
    ensureHeartbeat();
  } catch (error) {
    if (active(job)) {
      reportDownloadFailure(job, error, 'request', 'network');
      finishDownload(job, 'error', 'stream');
    }
    throw error;
  }
};

// Hold a shared lock from before renewal through completion, including cancellation and failures.
const startDownload = async function (url: string) {
  if (!navigator.locks) return launchDownload(url);
  return new Promise<void>((resolve, reject) => {
    void navigator.locks.request(mediaLock, { mode: 'shared' }, async () => {
      await launchDownload(url);
      resolve();
      if (!snapshot.some(active)) return;
      await new Promise<void>((done) => {
        const unsubscribe = subscribeDownloads(() => {
          if (snapshot.some(active)) return;
          unsubscribe();
          done();
        });
      });
    }).catch(reject);
  });
};

const installMediaBridge = function () {
  const handler = async (event: MessageEvent) => {
    if (event.data?.type === 'vault:download') {
      const job = downloads.get(event.data.downloadId);
      if (!job || event.source !== job.worker || !active(job)) return;
      const { status, received, total, reason } = event.data;
      if (total !== job.total || !Number.isSafeInteger(received) || received < job.received || received > total) {
        finishDownload(job, 'error', 'length');
        return;
      }
      job.received = received;
      if (status === 'complete') finishDownload(job, received === total ? 'complete' : 'error', received === total ? undefined : 'length');
      else if (status === 'error' || status === 'cancelled') finishDownload(job, status, typeof reason === 'string' ? reason : 'stream');
      else {
        job.status = 'streaming';
        publish();
      }
      return;
    }
    if (event.data?.type === 'vault:cancel') {
      const id = new URL(event.data.url).pathname.split('/')[2];
      media.get(id)?.cancel(event.data.streamId);
      media.get(id)?.streams.delete(event.data.streamId);
      return;
    }
    if (event.data?.type !== 'vault:range' || !event.ports[0]) return;
    const port = event.ports[0];
    let job: DownloadJob | undefined;
    try {
      const path = new URL(event.data.url);
      const id = path.pathname.split('/')[2];
      const item = media.get(id);
      const downloadId = path.searchParams.get('download') ?? undefined;
      job = downloadId ? downloads.get(downloadId) : undefined;
      if (!item || (!item.overlayOpen && !job) || (downloadId && (!job || !active(job)))) throw new Error('locked');
      if (event.data.info) {
        port.postMessage({ size: item.size, mime: item.mime, title: item.title });
        return;
      }
      item.streams.set(event.data.streamId, downloadId);
      const data = await item.read(event.data.from, event.data.to, event.data.streamId, event.data.end);
      port.postMessage({ data }, [data.buffer]);
    } catch (error) {
      // Log once in the page console, before the worker reports the same failure back.
      const diagnostic = downloadDiagnostic(error, 'response', 'stream', job?.received ?? 0, job?.total ?? 0);
      if (job && (active(job) || diagnostic.httpStatus === 401)) reportDownloadFailure(job, error, 'response', 'stream');
      // Preserve only a diagnostic category; never send credentials, keys, plaintext or raw exception messages.
      const reason = error instanceof Error ? error.name : 'Error';
      port.postMessage({ error: true, reason });
    }
  };

  const changed = function () {
    if (!media.size) return;
    const controller = navigator.serviceWorker.controller;
    if (controller && !snapshot.some(active)) {
      for (const item of media.values()) item.worker = controller;
      return;
    }
    for (const job of downloads.values()) if (active(job)) finishDownload(job, 'error', 'worker-changed');
    for (const item of media.values()) item.dispose();
    media.clear();
    if (heartbeat !== undefined) clearInterval(heartbeat);
    heartbeat = undefined;
  };

  navigator.serviceWorker?.addEventListener('message', handler);
  navigator.serviceWorker?.addEventListener('controllerchange', changed);
  return () => {
    navigator.serviceWorker?.removeEventListener('message', handler);
    navigator.serviceWorker?.removeEventListener('controllerchange', changed);
    clearMedia();
  };
};

const mediaUrl = async function (video: PlainVideo, keys: Keys, namespace?: string) {
  clearMediaEntries('replaced');
  const generation = ++mediaGeneration;
  let stage = 'worker-ready';
  try {
    if (!('serviceWorker' in navigator) || !isSecureContext) throw new Error('secure');
    let readyTimeout: ReturnType<typeof setTimeout> | undefined;
    let registration: ServiceWorkerRegistration;
    try {
      registration = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<never>((_, reject) => {
          readyTimeout = setTimeout(() => reject(new Error('worker-ready')), 10000);
        })
      ]);
    } finally {
      if (readyTimeout !== undefined) clearTimeout(readyTimeout);
    }
    // noinspection JSUnusedAssignment used in catch
    stage = 'worker-control';
    if (!navigator.serviceWorker.controller)
      await new Promise<void>((resolve, reject) => {
        const listener = function () {
          if (!navigator.serviceWorker.controller) return;
          clearTimeout(timeout);
          navigator.serviceWorker.removeEventListener('controllerchange', listener);
          resolve();
        };

        const timeout = setTimeout(() => {
          navigator.serviceWorker.removeEventListener('controllerchange', listener);
          reject(new Error('worker-control'));
        }, 10000);

        navigator.serviceWorker.addEventListener('controllerchange', listener);
        try {
          // An active registration may exist without controlling this document (e.g. a bypass reload).
          registration.active?.postMessage({ type: 'vault:claim' });
        } catch (error) {
          clearTimeout(timeout);
          navigator.serviceWorker.removeEventListener('controllerchange', listener);
          reject(error);
        }
      });
    // noinspection JSUnusedAssignment used in catch
    stage = 'worker-client';
    const owner = await new Promise<string>((resolve, reject) => {
      const channel = new MessageChannel();
      const fail = function () {
        clearTimeout(timeout);
        channel.port1.close();
        reject(new Error('worker-client'));
      };
      const timeout = setTimeout(fail, 10000);
      channel.port1.onmessage = (event) => {
        clearTimeout(timeout);
        channel.port1.close();
        if (typeof event.data !== 'string' || !event.data) reject(new Error('worker-client'));
        else resolve(event.data);
      };
      channel.port1.onmessageerror = fail;
      try {
        navigator.serviceWorker.controller!.postMessage({ type: 'vault:client' }, [channel.port2]);
      } catch (error) {
        clearTimeout(timeout);
        channel.port1.close();
        reject(error);
      }
    });
    // noinspection JSUnusedAssignment used in catch
    stage = 'file-open';
    const id = crypto.randomUUID();
    const reader = await openMedia(video, keys, namespace);
    if (generation !== mediaGeneration) {
      reader.dispose();
      throw new DOMException('Aborted', 'AbortError');
    }
    media.set(id, { ...reader, title: video.plainTitle, overlayOpen: true, worker: navigator.serviceWorker.controller!, streams: new Map() });
    ensureHeartbeat();
    return {
      url: `/__media/${id}/${video.videoId}/${owner}`,
      dispose: () => {
        const item = media.get(id);
        if (!item) return;
        item.overlayOpen = false;
        for (const job of downloads.values()) if (job.mediaId === id && active(job)) finishDownload(job, 'cancelled', 'overlay-closed');
        releaseIfIdle(id);
      }
    };
  } catch (error) {
    // Do not log video metadata, credentials, keys or message payloads.
    console.error('Video preparation failed', {
      stage,
      name: error instanceof Error ? error.name : typeof error,
      message: error instanceof Error ? error.message : 'Unknown error',
      controllerState: navigator.serviceWorker?.controller?.state ?? null
    });
    throw error;
  }
};

const clearMedia = function () {
  mediaGeneration++;
  const interrupted = [...downloads.values()].find((job) => active(job) || job.reason === 'locked');
  clearMediaEntries('locked');
  downloads.clear();
  if (interrupted) downloads.set(interrupted.id, { ...interrupted, title: '', mediaId: '', received: 0, total: 0, status: 'error', reason: 'locked' });
  publish();
};

export { installMediaBridge, mediaUrl, clearMedia, startDownload, cancelDownload, dismissDownload, subscribeDownloads, downloadSnapshot, DownloadState };
