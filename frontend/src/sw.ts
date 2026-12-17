/// <reference lib="webworker" />
import { mediaLock } from './lib/mediaActivity';
import { range } from './lib/byteRange';
import { mediaHeaders } from './lib/mediaSecurity';
import { transferEnd } from './lib/transferSizing';

interface ActiveDownload {
  stop: () => void;
  done: Promise<void>;
}

const activeDownloads = new Map<string, ActiveDownload>();

const sw = self as unknown as ServiceWorkerGlobalScope,
  cacheName = `vault-shell-${__BUILD_ID__}-__VIDEOVAULT_IMAGES_VERSION__`;

// The old worker owns all native downloads, including those started in another tab or an older app version.
const queryActivity = function (target: ServiceWorker | WindowClient, type: 'vault:heartbeat' | 'vault:video-view'): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timeout = setTimeout(() => {
      channel.port1.close();
      reject(new Error('Worker unavailable'));
    }, 2000);
    channel.port1.onmessage = (event) => {
      clearTimeout(timeout);
      channel.port1.close();
      if (type === 'vault:video-view' && typeof event.data === 'boolean') resolve(event.data);
      else if (type === 'vault:heartbeat' && Array.isArray(event.data?.downloads)) resolve(event.data.downloads.length > 0);
      else reject(new Error('Unknown media activity'));
    };
    target.postMessage({ type }, [channel.port2]);
  });
};

let checking: Promise<boolean> | undefined;

const tryUpdate = function () {
  const active = sw.registration?.active;
  if (!active || active === sw.serviceWorker) return Promise.resolve(false);
  if (checking) return checking;
  const check = async function () {
    if (await queryActivity(active, 'vault:heartbeat')) return true;
    if (!sw.navigator.locks) {
      // An unresponsive tab must never be treated as idle.
      const clients = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const tabs = clients.filter((client) => client.frameType !== 'nested' && ['/', '/index.html'].includes(new URL(client.url).pathname));
      if ((await Promise.all(tabs.map((tab) => queryActivity(tab, 'vault:video-view')))).some(Boolean)) return true;
    }
    await sw.skipWaiting();
    return false;
  };
  // Every open video view and each download holds a shared lock across tabs.
  const decide = async function () {
    return sw.navigator.locks
      ? sw.navigator.locks.request(mediaLock, { ifAvailable: true }, async (lock) => lock ? check() : true)
      : check();
  };
  checking = decide().catch(() => false).finally(() => {
    checking = undefined;
  });
  return checking;
};

sw.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const paths = await (await fetch('/precache.json', { cache: 'no-store' })).json();
      const cache = await caches.open(cacheName);
      await cache.addAll(paths.map((path: string) => new Request(path, { cache: 'reload' })));
      // Old app bundles cannot request activation themselves.
      await tryUpdate();
    })()
  );
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name.startsWith('vault-shell-') && name !== cacheName) await caches.delete(name);
      await sw.clients.claim();
    })()
  );
});

/** Short, overlapping leases avoid a single event reaching browser execution limits on long downloads. */
const holdWorker = function (done: Promise<unknown>) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 20_000);
    void done.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
};

sw.addEventListener('message', (event) => {
  if (event.data?.type === 'vault:try-update') {
    const source = event.source;
    event.waitUntil(tryUpdate().then((busy) => {
      if (busy) source?.postMessage({ type: 'vault:update-deferred' });
    }));
    return;
  }
  if (event.data?.type === 'vault:heartbeat') {
    event.ports[0]?.postMessage({ downloads: [...activeDownloads.keys()] });
    event.waitUntil(holdWorker(Promise.all([...activeDownloads.values()].map((download) => download.done))));
    return;
  }
  if (event.data?.type === 'vault:abort-download') {
    activeDownloads.get(event.data.downloadId)?.stop();
    return;
  }
  if (event.data?.type === 'vault:claim') {
    event.waitUntil(sw.clients.claim());
    return;
  }
  if (event.data?.type === 'vault:client' && event.source && 'id' in event.source) event.ports[0]?.postMessage(event.source.id);
});

const ask = function (client: Client, payload: Record<string, unknown>): Promise<{ size: number; mime: string; title: string; data: unknown }> {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel(),
      timeout = setTimeout(() => {
        channel.port1.close();
        reject(new Error('Client unavailable'));
      }, 30000);
    channel.port1.onmessage = (event) => {
      clearTimeout(timeout);
      channel.port1.close();
      if (event.data.error) reject(new Error(typeof event.data.reason === 'string' ? event.data.reason : 'Media unavailable'));
      else resolve(event.data);
    };
    client.postMessage({ type: 'vault:range', ...payload }, [channel.port2]);
  });
};

const media = async function (event: FetchEvent): Promise<Response> {
  let release!: () => void;
  const lifetime = new Promise<void>((resolve) => {
    release = resolve;
  });
  event.waitUntil(holdWorker(lifetime));
  const owner = new URL(event.request.url).pathname.split('/')[4];
  const client = await sw.clients.get(owner || event.clientId || '');
  if (!client) {
    release();
    return new Response(null, { status: 401 });
  }
  try {
    const url = event.request.url,
      info = await ask(client, { url, info: true });
    if (!info.size) {
      release();
      return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */0' } });
    }
    let start: number, end: number;
    try {
      [start, end] = range(event.request.headers.get('Range'), info.size);
    } catch {
      release();
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${info.size}` } });
    }
    const ranged = event.request.headers.has('Range'),
      download = new URL(url).searchParams.has('download');
    const downloadId = new URL(url).searchParams.get('download') ?? '';
    if (download && (start !== 0 || end !== info.size - 1 || activeDownloads.has(downloadId))) {
      release();
      client.postMessage({ type: 'vault:download', downloadId, status: 'error', received: 0, total: info.size, reason: 'range' });
      return new Response(null, { status: 416 });
    }
    const streamId = crypto.randomUUID();
    let ended = false;
    let offset = start;
    const notify = function (status: string, reason?: string) {
      if (download) {
        try {
          client.postMessage({ type: 'vault:download', downloadId, status, received: offset - start, total: info.size, reason });
        } catch {
          /* Owner tab has closed. */
        }
      }
    };
    const finish = function (status: string, reason?: string) {
      if (ended) return;
      ended = true;
      if (download) activeDownloads.delete(downloadId);
      notify(status, reason);
      release();
    };
    const cancel = function () {
      try {
        client.postMessage({ type: 'vault:cancel', url, streamId });
      } catch {
        /* Owner tab has closed. */
      }
    };
    let cancelled = false;
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const stream =
      event.request.method === 'HEAD'
        ? null
        : new ReadableStream(
            {
              start(controller) {
                streamController = controller;
              },

              async pull(controller) {
                if (cancelled) return;
                try {
                  if (offset > end) {
                    cancel();
                    controller.close();
                    finish('complete');
                    return;
                  }
                  const to = transferEnd(offset, end),
                    result = await ask(client, { url, from: offset, to, streamId, end });
                  if (cancelled) return;
                  if (!(result.data instanceof Uint8Array) || result.data.byteLength !== to - offset + 1) throw new Error('length');
                  controller.enqueue(result.data);
                  offset = to + 1;
                  notify('progress');
                } catch (error) {
                  cancel();
                  if (!cancelled) controller.error(error);
                  finish('error', error instanceof Error ? error.message : 'stream');
                }
              },

              cancel() {
                cancelled = true;
                cancel();
                finish('cancelled', 'browser');
              }
            },
            { highWaterMark: 1 }
          );
    if (event.request.method === 'HEAD') release();
    else if (download) {
      activeDownloads.set(downloadId, {
        done: lifetime,
        stop: () => {
          cancelled = true;
          cancel();
          streamController?.error(new Error('Download cancelled'));
          finish('cancelled', 'user');
        }
      });
      notify('started');
    }
    return new Response(event.request.method === 'HEAD' ? null : stream, {
      status: ranged ? 206 : 200,
      headers: {
        ...mediaHeaders(info.mime),
        'Content-Length': String(end - start + 1),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        ...(ranged ? { 'Content-Range': `bytes ${start}-${end}/${info.size}` } : {}),
        ...(download
          ? {
              'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${info.title}.${info.mime === 'video/mp4' ? 'mp4' : info.mime === 'video/webm' ? 'webm' : 'bin'}`).replace(
                /['()*]/g,
                (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
              )}`
            }
          : {})
      }
    });
  } catch {
    release();
    return new Response(null, { status: 503 });
  }
};

sw.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== sw.location.origin) return;
  if (url.pathname.startsWith('/__media/')) {
    event.respondWith(media(event));
    return;
  }
  if (event.request.method !== 'GET' || url.pathname.startsWith('/api/') || url.pathname === '/session' || url.pathname === '/login' || url.pathname === '/bootstrap') return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(cacheName),
        cached = await cache.match(event.request.mode === 'navigate' && url.pathname === '/' ? '/index.html' : event.request);
      if (cached) return cached;
      return fetch(event.request);
    })()
  );
});
