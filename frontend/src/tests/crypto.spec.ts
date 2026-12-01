// @vitest-environment node
import { beforeAll, expect, test, vi } from 'vitest';
import {
  createKeys,
  bytes,
  concat,
  base64,
  unbase64,
  canonical,
  encrypt,
  decrypt,
  encryptText,
  decryptText,
  sign,
  verify,
  layout,
  CHUNK,
  WRAPPED,
  STRIDE
} from '../lib/crypto';
import { cipherRange, range, openMedia } from '../lib/ranges';
import type { Keys, User, Video, Comment, CommentDto } from '../lib/types';
import { request } from '../lib/api';

vi.mock('../lib/api', () => ({ request: vi.fn() }));

let keys: Keys;

beforeAll(async () => {
  keys = {
    encryption: await crypto.subtle.generateKey({ name: 'AES-KW', length: 256 }, true, [
      'wrapKey',
      'unwrapKey'
    ]),
    auth: await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256', length: 256 }, true, [
      'sign',
      'verify'
    ])
  };
});

test('generates independent 256-bit encryption and authentication keys with fresh values', async () => {
  const first = await createKeys();
  const second = await createKeys();
  const raw = async function (key: CryptoKey) {
    return new Uint8Array(await crypto.subtle.exportKey('raw', key));
  };
  expect(first.encryption.algorithm).toMatchObject({ name: 'AES-KW', length: 256 });
  expect(first.auth.algorithm).toMatchObject({ name: 'HMAC', length: 256 });
  expect(await raw(first.encryption)).toHaveLength(32);
  expect(await raw(first.auth)).toHaveLength(32);
  expect(await raw(first.encryption)).not.toEqual(await raw(first.auth));
  expect(await raw(first.encryption)).not.toEqual(await raw(second.encryption));
  expect(await raw(first.auth)).not.toEqual(await raw(second.auth));
});

test('canonical JSON sorts nested keys and refuses non-JSON numbers', () => {
  expect(canonical({ z: 1, a: { z: 2, a: 'ä' } })).toBe('{"a":{"a":"ä","z":2},"z":1}');
  expect(() => canonical(NaN)).toThrow();
});

test.each([0, 1, CHUNK - 1, CHUNK, CHUNK + 1, CHUNK * 2])(
  'roundtrips %i bytes with authenticated empty and full chunks',
  async (size) => {
    const data = new Uint8Array(size).fill(42),
      cipher = await encrypt(new Blob([data]), 'video', 'v.video', keys);
    expect(layout(cipher.size)).toEqual({ count: Math.max(1, Math.ceil(size / CHUNK)), length: size });
    expect(bytes(await (await decrypt(cipher, 'video', 'v.video', keys)).arrayBuffer())).toEqual(data);
    await expect(decrypt(cipher, 'thumbnail', 'v.video', keys)).rejects.toThrow();
  }
);

test('detects tampering, truncation, reordering and wrong identities', async () => {
  const cipher = await encrypt(new Blob([new Uint8Array(CHUNK * 2)]), 'video', 'v.video', keys),
    data = bytes(await cipher.arrayBuffer());
  const changed = concat(data);
  changed[50] ^= 1;
  await expect(decrypt(new Blob([changed]), 'video', 'v.video', keys)).rejects.toThrow();
  await expect(decrypt(cipher.slice(0, 40 + STRIDE), 'video', 'v.video', keys)).rejects.toThrow();
  const swapped = new Blob([data.slice(0, 40), data.slice(40 + STRIDE), data.slice(40, 40 + STRIDE)]);
  await expect(decrypt(swapped, 'video', 'v.video', keys)).rejects.toThrow();
  await expect(decrypt(cipher, 'video', 'other.video', keys)).rejects.toThrow();
});

test('encrypts title/description independently and verifies metadata projection by stored text length', async () => {
  const title = await encryptText('Title', 'title', 'v', keys),
    description = await encryptText('Description', 'description', 'v', keys),
    video: Video = {
      deleted: false,
      videoId: 'v',
      title,
      description,
      recorded: '2026-01-01T00:00:00.000Z',
      lastModified: '2026-01-02T00:00:00.000Z',
      meta: { a: 1 },
      videoMimeType: 'video/mp4',
      thumbnailMimeType: 'image/png',
      hmac: ''
    };
  expect(await decryptText(title, 'title', 'v', keys)).toBe('Title');
  await expect(decryptText(description, 'title', 'v', keys)).rejects.toThrow();
  video.hmac = await sign(video, keys);
  await expect(verify(video, keys)).resolves.toBeUndefined();
  await expect(verify({ ...video, meta: { a: 2 } }, keys)).rejects.toThrow('integrity');
});

test('excludes displayName from comment HMACs while authenticating the author ID and other comment fields', async () => {
  const comment: Comment = { commentId: 'c1', videoId: 'v1', userId: 'u1', content: 'ciphertext', created: '2026-01-01T00:00:00.000Z', lastModified: '2026-01-02T00:00:00.000Z', edited: true, deleted: false, hmac: '' };
  comment.hmac = await sign(comment, keys);
  const dto: CommentDto = { ...comment, displayName: 'Alice' };
  await expect(verify(dto, keys)).resolves.toBeUndefined();
  await expect(verify({ ...dto, displayName: 'Renamed' } as CommentDto, keys)).resolves.toBeUndefined();
  await expect(verify({ ...dto, displayName: null } as CommentDto, keys)).resolves.toBeUndefined();
  expect(await sign(dto, keys)).toBe(comment.hmac);
  await expect(verify({ ...dto, userId: 'forged-author' }, keys)).rejects.toThrow('integrity');
  await expect(verify({ ...dto, edited: false }, keys)).rejects.toThrow('integrity');
});

test('matches Node RFC3394 wrapping and independent master key layout', async () => {
  const rawPassword = new Uint8Array(32).fill(7);
  const { createCipheriv } = await import('node:crypto');
  const enc = randomBytes32(2);

  const auth = randomBytes32(3);

  const wrap = (data: Uint8Array) => {
    const cipher = createCipheriv('id-aes256-wrap', rawPassword, Buffer.alloc(8, 0xa6));
    return Buffer.concat([cipher.update(data), cipher.final()]);
  };

  const user = {
    passwordKeySalt: base64(new Uint8Array(32).fill(1)),
    userKey: base64(concat(wrap(enc), wrap(auth)))
  } as User;
  // Unlock derivation is exercised in the real browser smoke; here verify the browser WebCrypto unwrap directly against Node's RFC3394 output.
  const wrapping = await crypto.subtle.importKey('raw', rawPassword, 'AES-KW', false, ['unwrapKey']);
  const restored = await crypto.subtle.unwrapKey(
    'raw',
    unbase64(user.userKey).slice(0, 40),
    wrapping,
    'AES-KW',
    'AES-KW',
    true,
    ['wrapKey']
  );
  expect(bytes(await crypto.subtle.exportKey('raw', restored))).toEqual(enc);
  expect(unbase64(user.userKey)).toHaveLength(80);
});

const randomBytes32 = function (value: number) {
  return new Uint8Array(32).fill(value);
};

test('range parser and mapping handle chunk boundaries, suffixes and incomplete requests', () => {
  const size = 40 + 2 * STRIDE;
  expect(cipherRange(CHUNK - 1, CHUNK, size)).toEqual({ first: 0, last: 1, from: 40, to: size - 1 });
  expect(range('bytes=-10', 100)).toEqual([90, 99]);
  expect(range('bytes=90-', 100)).toEqual([90, 99]);
  expect(() => range('bytes=100-', 100)).toThrow();
  expect(() => range('bytes=0-1,3-4', 100)).toThrow();
  expect(() => layout(WRAPPED + 1)).toThrow();
});

test('reads full ciphertext chunks but returns exactly a cross-boundary plaintext range', async () => {
  const plain = new Uint8Array(CHUNK * 3 + 7);
  for (let i = 0; i < plain.length; i++) plain[i] = i % 251;
  const cipher = bytes(await (await encrypt(new Blob([plain]), 'video', 'v.video', keys)).arrayBuffer());

  vi.mocked(request).mockImplementation(async (_path, init) => {
    if (init?.method === 'HEAD')
      return new Response(null, { headers: { 'Content-Length': String(cipher.length), 'X-Video-Transfer': 'transfer' } });
    const header = new Headers(init?.headers).get('Range')!;
    const [from, to] = range(header, cipher.length);
    return new Response(cipher.slice(from, to + 1), {
      status: 206,
      headers: { 'Content-Range': `bytes ${from}-${to}/${cipher.length}` }
    });
  });

  const media = await openMedia({ videoId: 'v', videoMimeType: 'video/mp4' } as Video, keys);
  expect(media.size).toBe(plain.length);
  expect(await media.read(CHUNK - 3, CHUNK + 3)).toEqual(plain.slice(CHUNK - 3, CHUNK + 4));
  expect(new Headers(vi.mocked(request).mock.calls.at(-1)?.[1]?.headers).get('Range')).toBe(
    `bytes=40-${40 + 2 * STRIDE - 1}`
  );
  cipher[40 + STRIDE + 15] ^= 1;
  await expect(media.read(CHUNK, CHUNK + 1)).rejects.toMatchObject({ phase: 'decryption', reason: 'decryption' });
});

test('renews download authorization through HEAD and uses the new context for subsequent ranges', async () => {
  const plain = new Uint8Array(CHUNK).fill(42);
  const cipher = bytes(await (await encrypt(new Blob([plain]), 'video', 'v.video', keys)).arrayBuffer());
  let context = 'initial';
  vi.mocked(request).mockClear();
  vi.mocked(request).mockImplementation(async (_path, init) => {
    if (init?.method === 'HEAD') return new Response(null, { headers: { 'Content-Length': String(cipher.length), 'X-Video-Transfer': context } });
    expect(new Headers(init?.headers).get('X-Video-Transfer')).toBe(context);
    const [from, to] = range(new Headers(init?.headers).get('Range'), cipher.length);
    return new Response(cipher.slice(from, to + 1), { status: 206, headers: { 'Content-Range': `bytes ${from}-${to}/${cipher.length}` } });
  });
  const media = await openMedia({ videoId: 'v', videoMimeType: 'video/mp4' } as Video, keys);
  context = 'renewed';
  await media.renewTransfer();
  expect(await media.read(0, plain.length - 1)).toEqual(plain);
  const calls = vi.mocked(request).mock.calls;
  expect(calls.filter(([, init]) => init?.method === 'HEAD')).toHaveLength(2);
  expect(calls.filter(([, init]) => new Headers(init?.headers).get('Range') === 'bytes=0-39')).toHaveLength(1);
  const error = Object.assign(new Error('Unauthorized'), { status: 401 });
  vi.mocked(request).mockRejectedValueOnce(error);
  await expect(media.renewTransfer()).rejects.toBe(error);
  media.dispose();
});

test.each(['missing-context', 'changed-size'])('rejects invalid download start responses (%s)', async (reason) => {
  const cipher = bytes(await (await encrypt(new Blob([new Uint8Array(CHUNK)]), 'video', 'v.video', keys)).arrayBuffer());
  vi.mocked(request).mockImplementation(async (_path, init) => {
    if (init?.method === 'HEAD') return new Response(null, { headers: { 'Content-Length': String(cipher.length), 'X-Video-Transfer': 'initial' } });
    return new Response(cipher.slice(0, 40), { status: 206, headers: { 'Content-Range': `bytes 0-39/${cipher.length}` } });
  });
  const media = await openMedia({ videoId: 'v', videoMimeType: 'video/mp4' } as Video, keys);
  vi.mocked(request).mockResolvedValueOnce(new Response(null, { headers: { 'Content-Length': String(cipher.length + (reason === 'changed-size' ? 1 : 0)), ...(reason === 'missing-context' ? {} : { 'X-Video-Transfer': 'renewed' }) } }));
  await expect(media.renewTransfer()).rejects.toThrow('transfer');
  media.dispose();
});

test('fetches only one block ahead before decrypting and reuses that ciphertext for the following read', async () => {
  const plain = new Uint8Array(CHUNK * 3 + 7).fill(42);
  const cipher = bytes(await (await encrypt(new Blob([plain]), 'video', 'v.video', keys)).arrayBuffer());
  vi.mocked(request).mockClear();
  vi.mocked(request).mockImplementation(async (_path, init) => {
    if (init?.method === 'HEAD') return new Response(null, { headers: { 'Content-Length': String(cipher.length), 'X-Video-Transfer': 'transfer' } });
    expect(new Headers(init?.headers).get('X-Video-Transfer')).toBe('transfer');
    const [from, to] = range(new Headers(init?.headers).get('Range'), cipher.length);
    return new Response(cipher.slice(from, to + 1), { status: 206, headers: { 'Content-Range': `bytes ${from}-${to}/${cipher.length}` } });
  });
  const media = await openMedia({ videoId: 'v', videoMimeType: 'video/mp4' } as Video, keys);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const original = crypto.subtle.decrypt.bind(crypto.subtle);
  const decryption = vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce(async (...args) => {
    await gate;
    return original(...args);
  });
  try {
    const first = media.read(0, CHUNK - 1, 'stream', plain.length - 1);
    await vi.waitFor(() => expect(decryption).toHaveBeenCalledOnce());
    const requested = vi.mocked(request).mock.calls.map(([, init]) => new Headers(init?.headers).get('Range'));
    expect(requested).toEqual([null, 'bytes=0-39', `bytes=40-${40 + STRIDE - 1}`, `bytes=${40 + STRIDE}-${cipher.length - 1}`]);
    release();
    expect(await first).toEqual(plain.slice(0, CHUNK));
    expect(await media.read(CHUNK, plain.length - 1, 'stream', plain.length - 1)).toEqual(plain.slice(CHUNK));
    expect(request).toHaveBeenCalledTimes(4);
  } finally {
    release();
    media.dispose();
    decryption.mockRestore();
  }
});

test('cancelling a stream aborts an outstanding prefetch without affecting another stream', async () => {
  const plain = new Uint8Array(CHUNK * 3).fill(7);
  const cipher = bytes(await (await encrypt(new Blob([plain]), 'video', 'v.video', keys)).arrayBuffer());
  let prefetchedSignal: AbortSignal | undefined;
  vi.mocked(request).mockImplementation(async (_path, init) => {
    if (init?.method === 'HEAD') return new Response(null, { headers: { 'Content-Length': String(cipher.length), 'X-Video-Transfer': 'transfer' } });
    const [from, to] = range(new Headers(init?.headers).get('Range'), cipher.length);
    if (from === 40 + STRIDE) {
      prefetchedSignal = init?.signal as AbortSignal;
      return new Promise<Response>((_resolve, reject) => {
        prefetchedSignal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    }
    return new Response(cipher.slice(from, to + 1), { status: 206, headers: { 'Content-Range': `bytes ${from}-${to}/${cipher.length}` } });
  });
  const media = await openMedia({ videoId: 'v', videoMimeType: 'video/mp4' } as Video, keys);
  expect(await media.read(0, CHUNK - 1, 'first', plain.length - 1)).toEqual(plain.slice(0, CHUNK));
  expect(prefetchedSignal?.aborted).toBe(false);
  media.cancel('first');
  expect(prefetchedSignal?.aborted).toBe(true);
  expect(await media.read(0, CHUNK - 1, 'second')).toEqual(plain.slice(0, CHUNK));
  media.dispose();
});


test.each(['request', 'headers', 'body', 'length'])('preserves the phase of a download %s failure', async (failure) => {
  const plain = new Uint8Array([1, 2, 3]);
  const cipher = bytes(await (await encrypt(new Blob([plain]), 'video', 'v.video', keys)).arrayBuffer());
  vi.mocked(request).mockImplementation(async (_path, init) => {
    if (init?.method === 'HEAD') return new Response(null, { headers: { 'Content-Length': String(cipher.length), 'X-Video-Transfer': 'transfer' } });
    return new Response(cipher.slice(0, 40), { status: 206, headers: { 'Content-Range': `bytes 0-39/${cipher.length}` } });
  });
  const media = await openMedia({ videoId: 'v', videoMimeType: 'video/mp4' } as Video, keys);
  vi.mocked(request).mockImplementation(async () => {
    if (failure === 'request') throw new TypeError('private network details');
    const body = failure === 'body' ? new ReadableStream({ start(controller) { controller.error(new TypeError('private body details')); } }) : cipher.slice(40, failure === 'length' ? 41 : undefined);
    return new Response(body, { status: failure === 'headers' ? 200 : 206, headers: { 'Content-Range': `bytes 40-${cipher.length - 1}/${cipher.length}` } });
  });
  try {
    await expect(media.read(0, 2)).rejects.toMatchObject({ phase: failure === 'request' ? 'request' : 'response', reason: failure === 'headers' ? 'range' : failure === 'length' ? 'length' : 'network' });
  } finally {
    media.dispose();
  }
});
