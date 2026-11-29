import { expect, test, vi } from 'vitest';
import { bootstrap, BOOTSTRAP, clearSession, json, SESSION, sessionValid, sessionInfo, logout } from '../lib/api';
import { inviteLink, passwordProblems, pwned, readInvitation, temporaryPassword } from '../lib/password';
import { config } from './fixtures';

const mockFetch = () => vi.spyOn(globalThis, 'fetch');

test('uses the cached bootstrap and refreshes it only on request', async () => {
  localStorage.setItem(BOOTSTRAP, JSON.stringify(config));
  const fetch = mockFetch().mockResolvedValue(new Response(JSON.stringify(config)));
  expect(await bootstrap()).toEqual(config);
  expect(fetch).not.toHaveBeenCalled();
  await bootstrap(true);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('loads dropdown options from bootstrap and preserves single/multiple text types', async () => {
  const dropdowns = { ...config, meta: { ...config.meta, fields: [false, true].map((multiple) => ({ ...config.meta.fields[0], key: multiple ? 'places' : 'place', multiple, options: ['Berlin', 'Paris'] })), sorting: [] } };
  mockFetch().mockResolvedValue(new Response(JSON.stringify(dropdowns)));
  expect(await bootstrap(true)).toEqual(dropdowns);
});

test.each(['People', { de: 'Personen' }, { en: 'People' }, { de: ' ', en: 'People' }, { de: 'Personen', en: '' }, { de: 'Personen', en: 'People', fr: 'Personnes' }])('rejects incomplete or invalid localized metadata names %j', async (name) => {
  const invalid = { ...config, meta: { ...config.meta, fields: [{ ...config.meta.fields[0], name }] } };
  mockFetch().mockResolvedValue(new Response(JSON.stringify(invalid)));
  await expect(bootstrap(true)).rejects.toThrow('configuration');
});

test.each([{ options: [] }, { options: ['Paris', 'Paris'] }, { options: [' '] }, { options: [1] }, { options: [' Paris '] }])('rejects malformed bootstrap dropdown options %j', async ({ options }) => {
  const invalid = { ...config, meta: { ...config.meta, fields: [{ ...config.meta.fields[0], options }] } };
  mockFetch().mockResolvedValue(new Response(JSON.stringify(invalid)));
  await expect(bootstrap(true)).rejects.toThrow('configuration');
});

test('uses same-origin cookies, never caches API responses and clears invalid session metadata', async () => {
  localStorage.setItem(SESSION, 'token');
  const fetch = mockFetch().mockResolvedValue(new Response(null, { status: 401 })),
    listener = vi.fn();

  window.addEventListener('vault:unauthorized', listener);

  await expect(json('/api/user/me')).rejects.toMatchObject({ status: 401 });
  expect(localStorage.getItem(SESSION)).toBeNull();
  expect(listener).toHaveBeenCalled();
  expect(new Headers(fetch.mock.calls[0][1]?.headers).get('Authorization')).toBeNull();
  expect(fetch.mock.calls[0][1]?.cache).toBe('no-store');
  window.removeEventListener('vault:unauthorized', listener);
});

test('fetches CSRF metadata before a write, sends cookies and accepts 204', async () => {
  clearSession();
  const fetch = mockFetch().mockResolvedValueOnce(new Response(JSON.stringify({ authenticated: true, csrfToken: 'csrf', expiresAt: Date.now() + 3600_000 }))).mockResolvedValueOnce(new Response(null, { status: 204 }));
  await expect(json('/api/user/change/password', {}, 'PATCH')).resolves.toBeUndefined();
  expect(fetch.mock.calls[0][0]).toBe('/session');
  expect(fetch.mock.calls[1][1]?.credentials).toBe('same-origin');
  expect(new Headers(fetch.mock.calls[1][1]?.headers).get('X-CSRF-Token')).toBe('csrf');
  clearSession();
});

test('validates public session expiry metadata for offline startup only', () => {
  localStorage.setItem(SESSION, JSON.stringify({ expiresAt: Date.now() + 1000 }));
  expect(sessionValid()).toBe(true);
  localStorage.setItem(SESSION, JSON.stringify({ expiresAt: 1 }));
  expect(sessionValid()).toBe(false);
  localStorage.setItem(SESSION, 'invalid');
  expect(sessionValid()).toBe(false);
});

test('logout everywhere sends a CSRF-protected request and clears only local session metadata', async () => {
  clearSession();
  const fetch = mockFetch().mockResolvedValueOnce(new Response(JSON.stringify({ authenticated: true, csrfToken: 'csrf', expiresAt: Date.now() + 3600_000 }))).mockResolvedValueOnce(new Response(null, { status: 204 }));
  await sessionInfo();
  await logout(true);
  expect(fetch.mock.calls[1][0]).toBe('/api/logout-everywhere');
  expect(new Headers(fetch.mock.calls[1][1]?.headers).get('X-CSRF-Token')).toBe('csrf');
  expect(localStorage.getItem(SESSION)).toBeNull();
});

test('enforces length and at least three character categories without forcing all four', () => {
  expect(passwordProblems('Short1!')).toContain('length');
  // noinspection SpellCheckingInspection
  expect(passwordProblems('abcdefghijklmnop')).toContain('categories');
  // noinspection SpellCheckingInspection
  expect(passwordProblems('Abcdefghijkl1')).toEqual([]);
  expect(passwordProblems(temporaryPassword())).toEqual([]);
});

test('HIBP sends only a 5-character prefix with padding, and matches suffixes locally', async () => {
  // noinspection SpellCheckingInspection
  const password = 'Abcdefghijkl1!',
    hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(password))), (n) =>
      n.toString(16).padStart(2, '0')
    )
      .join('')
      .toUpperCase();
  const fetch = mockFetch().mockResolvedValue(new Response(`${hash.slice(5)}:4\r\nOTHER:0`));
  expect(await pwned(password)).toBe('breached');
  expect(fetch.mock.calls[0][0]).toBe(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`);
  expect(fetch.mock.calls[0][1]).toMatchObject({
    headers: { 'Add-Padding': 'true' },
    credentials: 'omit',
    referrerPolicy: 'no-referrer'
  });
  expect(JSON.stringify(fetch.mock.calls)).not.toContain(password);
});

test('HIBP ignores padding records and reports outages without blocking policy on its own', async () => {
  const fetch = mockFetch().mockResolvedValue(new Response('OTHER:0'));
  // noinspection SpellCheckingInspection
  expect(await pwned('Abcdefghijkl1!')).toBe('safe');
  fetch.mockRejectedValue(new TypeError('offline'));
  // noinspection SpellCheckingInspection
  expect(await pwned('Abcdefghijkl1!')).toBe('unavailable');
});

test('invitation JSON uses a base64url fragment and is immediately scrubbed', () => {
  const value = { type: 'invite' as const, username: 'üser', password: 'Aa1!secretSecret' },
    link = inviteLink(value);
  expect(link.split('#')[1]).toMatch(/^[A-Za-z0-9_-]+$/);
  history.replaceState(null, '', `/#${link.split('#')[1]}`);
  expect(readInvitation()).toEqual(value);
  expect(location.hash).toBe('');
  history.replaceState(null, '', '/#invalid');
  expect(readInvitation()).toBeNull();
  expect(location.hash).toBe('');
});

test('discarding malformed cached bootstrap falls back to the validated server configuration', async () => {
  localStorage.setItem(
    BOOTSTRAP,
    JSON.stringify({
      ...config,
      meta: { ...config.meta, sorting: [{ source: 'meta', key: 'missing', direction: 'asc' }] }
    })
  );
  const fetch = mockFetch().mockResolvedValue(new Response(JSON.stringify(config)));
  expect(await bootstrap()).toEqual(config);
  expect(fetch).toHaveBeenCalledOnce();
});

test('persists refreshed expiry headers without shortening metadata or recreating a cleared session', async () => {
  const expiresAt = Date.now() + 1000;
  localStorage.setItem(SESSION, JSON.stringify({ expiresAt, marker: 'same-session' }));
  const fetch = mockFetch().mockImplementation(async () => new Response('{}', { headers: { 'X-Session-Expires-At': String(expiresAt + 60_000) } }));
  await json('/api/user/me');
  expect(JSON.parse(localStorage.getItem(SESSION)!)).toEqual({ expiresAt: expiresAt + 60_000, marker: 'same-session' });
  fetch.mockImplementation(async () => new Response('{}', { headers: { 'X-Session-Expires-At': String(expiresAt + 30_000) } }));
  await json('/api/user/me');
  expect(JSON.parse(localStorage.getItem(SESSION)!).expiresAt).toBe(expiresAt + 60_000);
  clearSession();
  await json('/api/user/me');
  expect(localStorage.getItem(SESSION)).toBeNull();
});

test('session metadata has a stable public fingerprint across renewals and a different one after a new login', async () => {
  clearSession();
  const fetch = mockFetch().mockResolvedValue(new Response(JSON.stringify({ authenticated: true, csrfToken: 'first-session-csrf', expiresAt: Date.now() + 1000 })));
  await sessionInfo();
  const first = JSON.parse(localStorage.getItem(SESSION)!);
  expect(first.marker).toMatch(/^[a-f0-9]{64}$/);
  expect(first.marker).not.toContain('first-session-csrf');
  fetch.mockResolvedValue(new Response(JSON.stringify({ authenticated: true, csrfToken: 'first-session-csrf', expiresAt: Date.now() + 60_000 })));
  await sessionInfo();
  expect(JSON.parse(localStorage.getItem(SESSION)!).marker).toBe(first.marker);
  fetch.mockResolvedValue(new Response(JSON.stringify({ authenticated: true, csrfToken: 'new-session-csrf', expiresAt: Date.now() + 60_000 })));
  await sessionInfo();
  expect(JSON.parse(localStorage.getItem(SESSION)!).marker).not.toBe(first.marker);
});
