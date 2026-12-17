import { beforeEach, expect, test, vi } from 'vitest';

let handlers: Map<string, (event: { waitUntil: (promise: Promise<unknown>) => void }) => void>;
let addAll: ReturnType<typeof vi.fn>;
let skipWaiting: ReturnType<typeof vi.fn>;
let claim: ReturnType<typeof vi.fn>;
let open: ReturnType<typeof vi.fn>;
let remove: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  vi.resetModules();
  handlers = new Map();
  addAll = vi.fn().mockResolvedValue(undefined);
  skipWaiting = vi.fn().mockResolvedValue(undefined);
  claim = vi.fn().mockResolvedValue(undefined);
  open = vi.fn().mockResolvedValue({ addAll });
  remove = vi.fn().mockResolvedValue(true);
  vi.stubGlobal('self', {
    addEventListener: (type: string, handler: (event: { waitUntil: (promise: Promise<unknown>) => void }) => void) => handlers.set(type, handler),
    skipWaiting,
    clients: { claim }
  });
  vi.stubGlobal('caches', { open, delete: remove, keys: vi.fn().mockResolvedValue([]) });
  const NativeRequest = globalThis.Request;
  vi.stubGlobal(
    'Request',
    class extends NativeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(typeof input === 'string' ? new URL(input, 'https://vault.test') : input, init);
      }
    }
  );
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(['/index.html', '/logo.png', '/icon-32.png']))));
  await import('../sw');
});

const dispatch = async function (type: string) {
  let completion: Promise<unknown> | undefined;
  handlers.get(type)!({
    waitUntil: (promise) => {
      completion = promise;
    }
  });
  await completion;
};

test('versions the app cache by build and image content and reloads every precached resource from the network', async () => {
  await dispatch('install');
  expect(fetch).toHaveBeenCalledWith('/precache.json', { cache: 'no-store' });
  expect(open).toHaveBeenCalledWith(expect.stringMatching(/^vault-shell-.+-__VIDEOVAULT_IMAGES_VERSION__$/));
  const requests = addAll.mock.calls[0][0] as Request[];
  expect(requests.map((request) => new URL(request.url).pathname)).toEqual(['/index.html', '/logo.png', '/icon-32.png']);
  expect(requests.every((request) => request.cache === 'reload')).toBe(true);
  expect(skipWaiting).not.toHaveBeenCalled();
});

test('serves a static asset from the app cache without a network request', async () => {
  const asset = new Response(new Uint8Array([1, 2, 3]), {
    headers: { 'Content-Type': 'image/png' }
  });
  const match = vi.fn().mockResolvedValue(asset);
  open.mockResolvedValueOnce({ match });
  Object.assign(self, { location: { origin: 'https://vault.test' } });
  const request = new Request('https://vault.test/logo.png');
  let response: Promise<Response> | undefined;
  const handler = handlers.get('fetch') as unknown as (event: { request: Request; respondWith: (promise: Promise<Response>) => void }) => void;
  handler({
    request,
    respondWith: (promise) => {
      response = promise;
    }
  });
  expect(await response).toBe(asset);
  expect(match).toHaveBeenCalledWith(request);
  expect(fetch).not.toHaveBeenCalled();
});

test('a failed image fetch does not activate the new worker or remove the old cache', async () => {
  addAll.mockRejectedValueOnce(new Error('Offline'));
  await expect(dispatch('install')).rejects.toThrow('Offline');
  expect(skipWaiting).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

test('claims an already open uncontrolled page when requested by the media bridge', async () => {
  let completion: Promise<unknown> | undefined;
  const handler = handlers.get('message') as unknown as (event: { data: { type: string }; waitUntil: (promise: Promise<unknown>) => void }) => void;
  handler({
    data: { type: 'vault:claim' },
    waitUntil: (promise) => {
      completion = promise;
    }
  });
  await completion;
  expect(claim).toHaveBeenCalledOnce();
});

test('activation removes old app caches while retaining the current cache and unrelated caches', async () => {
  await dispatch('install');
  const current = open.mock.calls[0][0];
  vi.mocked(caches.keys).mockResolvedValueOnce(['vault-shell-old', current, 'other-application']);
  await dispatch('activate');
  expect(remove).toHaveBeenCalledExactlyOnceWith('vault-shell-old');
  expect(claim).toHaveBeenCalledOnce();
});

const mediaResponse = async function (method = 'GET', size = 10_000_000, download = false, short = false) {
  vi.stubGlobal(
    'MessageChannel',
    class {
      port1 = { onmessage: null as ((event: { data: unknown }) => void) | null, close: vi.fn() };
      // noinspection JSUnusedGlobalSymbols used by vitest
      port2 = { postMessage: (data: unknown) => queueMicrotask(() => this.port1.onmessage?.({ data })) };
    }
  );
  const client = {
    postMessage: vi.fn((message: { type: string; info?: boolean; from: number; to: number }, ports?: { postMessage: (data: unknown) => void }[]) => {
      if (message.type !== 'vault:range') return;
      ports![0].postMessage(message.info ? { size, mime: 'video/mp4', title: 'My video' } : { data: new Uint8Array(message.to - message.from + (short ? 0 : 1)) });
    })
  };
  Object.assign(self, { location: { origin: 'https://vault.test' }, clients: { get: vi.fn().mockResolvedValue(client) } });
  let lifetime: Promise<unknown> | undefined;
  let response: Promise<Response> | undefined;
  const handler = handlers.get('fetch') as unknown as (event: { request: Request; clientId: string; waitUntil: (promise: Promise<unknown>) => void; respondWith: (promise: Promise<Response>) => void }) => void;
  handler({
    request: new Request('https://vault.test/__media/id/video/owner' + (download ? '?download=job' : ''), { method }),
    clientId: 'owner',
    waitUntil: (promise) => {
      lifetime = promise;
    },
    respondWith: (value) => {
      response = value;
    }
  });
  return { response: await response!, client, lifetime };
};

test('virtual HEAD requests never start a download or prefetch', async () => {
  const { response, client } = await mediaResponse('HEAD');
  expect(response.status).toBe(200);
  expect(response.body).toBeNull();
  expect(client.postMessage).toHaveBeenCalledOnce();
  expect(client.postMessage.mock.calls[0][0].info).toBe(true);
});

test('streams approximately 4 MiB in complete chunk groups and releases the stream after its final block', async () => {
  const { response, client } = await mediaResponse();
  expect((await response.arrayBuffer()).byteLength).toBe(10_000_000);
  const ranges = client.postMessage.mock.calls.map(([message]) => message).filter((message) => message.type === 'vault:range' && !message.info);
  const block = 120 * 34 * 1024;
  expect(ranges).toEqual([expect.objectContaining({ from: 0, to: block - 1, end: 9_999_999 }), expect.objectContaining({ from: block, to: block * 2 - 1 }), expect.objectContaining({ from: block * 2, to: 9_999_999 })]);
  expect(client.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'vault:cancel' }));
});

test('cancelling native consumption forwards cancellation to the page and stops further blocks', async () => {
  const { response, client } = await mediaResponse();
  await response.body!.cancel();
  expect(client.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'vault:cancel' }));
});

test('download completion waits for the full stream and reports exact plaintext byte counts', async () => {
  const { response, client, lifetime } = await mediaResponse('GET', 10_000_000, true);
  expect((await response.arrayBuffer()).byteLength).toBe(10_000_000);
  await lifetime;
  expect(client.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'vault:download', downloadId: 'job', status: 'complete', received: 10_000_000, total: 10_000_000 }));
});

test('a short block fails the stream instead of reporting a completed download', async () => {
  const { response, client, lifetime } = await mediaResponse('GET', 100, true, true);
  await expect(response.arrayBuffer()).rejects.toThrow('length');
  await lifetime;
  expect(client.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'vault:download', status: 'error', received: 0, total: 100 }));
});

test('local heartbeats are extendable events and acknowledge the active download IDs', async () => {
  let done: Promise<unknown> | undefined;
  const port = { postMessage: vi.fn() };
  const handler = handlers.get('message') as unknown as (event: { data: { type: string }; ports: (typeof port)[]; waitUntil: (promise: Promise<unknown>) => void }) => void;
  handler({
    data: { type: 'vault:heartbeat' },
    ports: [port],
    waitUntil: (promise) => {
      done = promise;
    }
  });
  await done;
  expect(port.postMessage).toHaveBeenCalledWith({ downloads: [] });
});

test('heartbeat leases overlap the fetch lease without keeping one event pending indefinitely', async () => {
  vi.useFakeTimers();
  try {
    const { response, lifetime } = await mediaResponse('GET', 10_000_000, true);
    let fetchReleased = false;
    void lifetime!.then(() => {
      fetchReleased = true;
    });
    await vi.advanceTimersByTimeAsync(10_000);
    let heartbeatLifetime: Promise<unknown> | undefined;
    let heartbeatReleased = false;
    const port = { postMessage: vi.fn() };
    const handler = handlers.get('message') as unknown as (event: { data: { type: string }; ports: (typeof port)[]; waitUntil: (promise: Promise<unknown>) => void }) => void;
    handler({
      data: { type: 'vault:heartbeat' },
      ports: [port],
      waitUntil: (promise) => {
        heartbeatLifetime = promise;
      }
    });
    void heartbeatLifetime!.then(() => {
      heartbeatReleased = true;
    });
    expect(port.postMessage).toHaveBeenCalledWith({ downloads: ['job'] });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchReleased).toBe(true);
    expect(heartbeatReleased).toBe(false);
    await response.body!.cancel();
    await heartbeatLifetime;
    expect(heartbeatReleased).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test('defers for a starting download or a stream in another tab, then activates when both are clear', async () => {
  const { response } = await mediaResponse('GET', 100, true);
  const source = { postMessage: vi.fn() };
  const handle = handlers.get('message') as unknown as (event: {
    data: { type: string }; source?: typeof source; ports?: MessagePort[]; waitUntil: (promise: Promise<unknown>) => void;
  }) => void;
  const active = { postMessage: vi.fn((data, ports) => handle({ data, ports, waitUntil: () => {} })) };
  let locked = true;
  Object.assign(self, {
    registration: { active },
    navigator: { locks: { request: vi.fn((_name, _options, callback) => callback(locked ? null : {})) } }
  });
  const attempt = async function () {
    let result: Promise<unknown> | undefined;
    handle({ data: { type: 'vault:try-update' }, source, waitUntil: (promise) => { result = promise; } });
    await result;
  };

  await attempt();
  expect(active.postMessage).not.toHaveBeenCalled();
  locked = false;
  await attempt();
  expect(source.postMessage).toHaveBeenCalledTimes(2);
  expect(source.postMessage).toHaveBeenCalledWith({ type: 'vault:update-deferred' });
  expect(skipWaiting).not.toHaveBeenCalled();
  await response.body!.cancel();
  await attempt();
  expect(skipWaiting).toHaveBeenCalledOnce();
});

test('a missing heartbeat never authorizes a takeover', async () => {
  vi.useFakeTimers();
  try {
    Object.assign(self, { registration: { active: { postMessage: vi.fn() } }, navigator: {} });
    const install = dispatch('install');
    await vi.advanceTimersByTimeAsync(2500);
    await install;
    expect(skipWaiting).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test('without Web Locks, checks every app tab for open video views before activation', async () => {
  let openView = true;
  const reply = (value: unknown) => vi.fn((_message, ports) => ports[0].postMessage(value));
  const idle = { url: 'https://vault.test/', postMessage: reply(false) };
  const other = { url: 'https://vault.test/index.html#video', postMessage: reply(true) };
  Object.assign(self, {
    registration: { active: { postMessage: reply({ downloads: [] }) } },
    navigator: {},
    clients: { matchAll: async () => [idle, { ...other, postMessage: openView ? other.postMessage : reply(false) }] }
  });
  await dispatch('install');
  expect(idle.postMessage).toHaveBeenCalledWith({ type: 'vault:video-view' }, expect.any(Array));
  expect(other.postMessage).toHaveBeenCalledOnce();
  expect(skipWaiting).not.toHaveBeenCalled();
  openView = false;
  let completion: Promise<unknown> | undefined;
  const retry = handlers.get('message') as unknown as (event: { data: { type: string }; waitUntil: (promise: Promise<unknown>) => void }) => void;
  retry({
    data: { type: 'vault:try-update' },
    waitUntil: (promise) => {
      completion = promise;
    }
  });
  await completion;
  expect(skipWaiting).toHaveBeenCalledOnce();
});
