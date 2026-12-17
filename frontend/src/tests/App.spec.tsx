import { beforeEach, expect, test, vi } from 'vitest';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { updateDeferred } from '../lib/workerRegistration';
import App from '../App';
import { config, video } from './fixtures';
import { BOOTSTRAP, SESSION, clearSession } from '../lib/api';
import * as cache from '../lib/cache';
import { createKeys, passwordAttributes, unlock, verify, decryptText, loginHash } from '../lib/crypto';

vi.mock('../lib/workerRegistration', () => ({ updateDeferred: vi.fn(() => false) }));

vi.mock('../lib/crypto', async () => {
  const actual = await vi.importActual('../lib/crypto');
  return {
    ...actual,
    loginHash: vi.fn().mockResolvedValue('login-hash'),
    createKeys: vi.fn().mockResolvedValue({ encryption: {}, auth: {} }),
    passwordAttributes: vi
      .fn()
      .mockResolvedValue({ loginHash: 'client-proof', passwordKeySalt: 'new-salt', userKey: 'new-wrapped' }),
    unlock: vi.fn().mockResolvedValue({ encryption: {}, auth: {} }),
    verify: vi.fn().mockResolvedValue(undefined),
    decryptText: vi.fn(async (value: string) => (value === 'ciphertext' ? 'A walk' : 'By the river'))
  };
});

vi.mock('../components/Thumbnail', () => ({ Thumbnail: () => <div>thumbnail</div> }));

const user = {
  userId: 'u1',
  username: 'reader',
  displayName: 'Reader',
  passwordKeySalt: 'salt',
  userKey: 'wrapped',
  admin: false,
  editor: false,
  moderator: false
};
const expiresAt = Date.now() + 3600_000;
let authenticated: boolean;
let calls: string[];

beforeEach(async () => {
  await cache.removePrefix('');
  calls = [];
  clearSession();
  authenticated = false;
  vi.clearAllMocks();

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = String(input);
    calls.push(path);
    if (path === '/bootstrap') return new Response(JSON.stringify(config));
    if (path === '/session') return new Response(JSON.stringify({ authenticated, csrfToken: 'csrf', expiresAt: authenticated ? expiresAt : null }));
    if (path === '/login') { authenticated = true; return new Response(JSON.stringify({ authenticated: true, csrfToken: 'csrf', expiresAt })); }
    if (path === '/api/logout' || path === '/api/logout-everywhere') { authenticated = false; return new Response(null, { status: 204 }); }
    if (path === '/api/user/me') return new Response(JSON.stringify(user));
    if (path.startsWith('/api/video/'))
      return new Response(JSON.stringify([{ ...video, plainTitle: undefined, plainDescription: undefined }]));
    throw new Error(`Unexpected ${path}`);
  });
});

const login = async function () {
  const actor = userEvent.setup();
  render(<App />);
  await actor.type(await screen.findByLabelText('Benutzername'), 'reader');
  await actor.type(screen.getByLabelText('Passwort'), 'SomePassword1!');
  await actor.click(screen.getByRole('button', { name: 'Anmelden' }));
  await screen.findByRole('heading', { name: 'A walk' });
  return actor;
};

test.each(['de', 'en'])('uses the configured application title in the worker update notice (%s)', async (language) => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) =>
    String(input) === '/bootstrap'
      ? new Response(JSON.stringify({ ...config, app: { title: 'Familie & Freunde' } }))
      : original(input, init)
  );
  render(<App />);
  await screen.findByText('Familie & Freunde');
  if (language === 'en') fireEvent.click(screen.getByRole('button', { name: 'Sprache wechseln' }));
  vi.mocked(updateDeferred).mockReturnValueOnce(true);
  act(() => window.dispatchEvent(new Event('vault:worker-update')));
  expect(screen.getByRole('status')).toHaveTextContent(
    language === 'de'
      ? 'Update verfügbar. Familie & Freunde wird automatisch aktualisiert, sobald alle Videoansichten geschlossen und alle Downloads abgeschlossen sind.'
      : 'Update available. Familie & Freunde will update automatically once all video views are closed and all downloads have finished.'
  );
  act(() => window.dispatchEvent(new Event('vault:worker-update')));
  expect(screen.queryByRole('status')).toBeNull();
});

test('logs in, loads since=0, stores ciphertext only and grays out forbidden actions', async () => {
  const actor = await login();
  expect(screen.getByText('1 Video · verschlüsselt gespeichert')).toBeVisible();
  expect(JSON.parse(localStorage.getItem(SESSION)!)).toEqual({ expiresAt, marker: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(screen.getByRole('banner')).toContainElement(screen.getByRole('combobox', { name: 'Design' }));
  expect(screen.getByRole('banner').querySelector('img')).toHaveAttribute('src', '/logo.png');
  expect(screen.getByRole('contentinfo').querySelector('img')).toHaveAttribute('src', '/videovault-logo.png');
  expect(screen.getByRole('link', { name: /Powered by VideoVault/ })).toHaveAttribute(
    'href',
    'https://video-vault.de/'
  );
  await actor.click(screen.getByRole('button', { name: 'Benutzermenü' }));
  expect(screen.getByRole('link', { name: /Sicherheitsarchitektur/ })).toHaveAttribute(
    'href',
    'https://video-vault.de/de/sicherheit.html'
  );
  expect(calls).toContain('/api/video/0');
  expect(screen.getByRole('button', { name: /Video hinzufügen/ })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Benutzerverwaltung' })).toBeDisabled();
  await waitFor(async () => {
    const stored = await cache.get<cache.Catalog>(`${config.instanceSalt}:u1:catalog`);
    expect(stored?.videos[0].title).toBe('ciphertext');
    expect(stored?.videos[0]).not.toHaveProperty('plainTitle');
  });
  await actor.click(screen.getByRole('button', { name: /Aktualisieren/ }));
  await waitFor(() => expect(calls).toContain(`/api/video/${Date.parse(video.lastModified)}`));
});

test.each([204, 409])(
  'initializes empty admin keys on first login and unlocks only the stored envelope (HTTP %i)',
  async (status) => {
    let reads = 0;
    const stored = { ...user, admin: true, passwordKeySalt: 'stored-salt', userKey: 'stored-wrapped' };
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input) === '/api/user/me') {
        reads++;
        return new Response(
          JSON.stringify(reads === 1 ? { ...stored, userKey: '', passwordKeySalt: '' } : stored)
        );
      }
      if (String(input) === '/api/user/initialize-keys') {
        expect(JSON.parse(String(init?.body))).toEqual({
          passwordKeySalt: 'new-salt',
          userKey: 'new-wrapped',
          oldLoginHash: 'login-hash'
        });
        return new Response(null, { status });
      }
      return original(input, init);
    });
    await login();
    expect(createKeys).toHaveBeenCalledOnce();
    expect(passwordAttributes).toHaveBeenCalledWith('SomePassword1!', user.username, config.instanceSalt, {
      encryption: {},
      auth: {}
    });
    expect(unlock).toHaveBeenCalledWith('SomePassword1!', stored);
    expect(JSON.parse(localStorage.getItem('videovault.user')!)).toEqual(stored);
  }
);

test('does not unlock or cache generated keys when initial persistence fails', async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (String(input) === '/api/user/me')
      return new Response(JSON.stringify({ ...user, admin: true, userKey: '', passwordKeySalt: '' }));
    if (String(input) === '/api/user/initialize-keys') return new Response(null, { status: 500 });
    return original(input, init);
  });
  const actor = userEvent.setup();
  render(<App />);
  await actor.type(await screen.findByLabelText('Benutzername'), 'reader');
  await actor.type(screen.getByLabelText('Passwort'), 'SomePassword1!');
  await actor.click(screen.getByRole('button', { name: 'Anmelden' }));
  await screen.findByRole('alert');
  expect(unlock).not.toHaveBeenCalled();
  expect(localStorage.getItem('videovault.user')).toBeNull();
});

test('searches decrypted content and switches all navigation language', async () => {
  const actor = await login();
   await actor.click(screen.getByRole('button', { name: 'Filter' }));
  expect(screen.getByLabelText('Personen')).toBeVisible();
  await actor.type(screen.getByRole('searchbox', { name: 'Videos durchsuchen' }), 'not found');
  expect(screen.queryByRole('heading', { name: 'A walk' })).not.toBeInTheDocument();
  await actor.click(screen.getByRole('button', { name: 'Zurücksetzen' }));
  expect(await screen.findByRole('heading', { name: 'A walk' })).toBeVisible();
  await actor.click(screen.getByRole('button', { name: 'Sprache wechseln' }));
  expect(screen.getByLabelText('People')).toBeVisible();
  expect(screen.queryByRole('searchbox', { name: 'Personen' })).not.toBeInTheDocument();
  expect(screen.getByText('1 video · stored encrypted')).toBeVisible();
  expect(screen.getByRole('button', { name: /Add video/ })).toBeDisabled();
  await actor.click(screen.getByRole('button', { name: 'User menu' }));
  expect(screen.getByRole('link', { name: /Security architecture/ })).toHaveAttribute('href', 'https://video-vault.de/en/security.html');
});

test('uses cached bootstrap and requests local password to unlock an existing cookie session', async () => {
  authenticated = true;
  localStorage.setItem(SESSION, JSON.stringify({ expiresAt }));
  localStorage.setItem(BOOTSTRAP, JSON.stringify(config));
  render(<App />);
  expect(await screen.findByRole('heading', { name: 'Archiv entsperren' })).toBeVisible();
  expect(calls).not.toContain('/bootstrap');
  expect(screen.queryByLabelText('Benutzername')).not.toBeInTheDocument();
  const actor = userEvent.setup();
  await actor.type(screen.getByLabelText('Passwort'), 'SomePassword1!');
  await actor.click(screen.getByRole('button', { name: 'Entsperren' }));
  expect(await screen.findByRole('heading', { name: 'A walk' })).toBeVisible();
  expect(calls).not.toContain('/login');
});

test('a 401 discards the token and returns to the login form', async () => {
  const actor = await login();
  vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 401 }));
  await actor.click(screen.getByRole('button', { name: /Aktualisieren/ }));
  expect(await screen.findByRole('button', { name: 'Anmelden' })).toBeVisible();
  expect(localStorage.getItem(SESSION)).toBeNull();
});

test('invitation links are scrubbed and require a password change before the catalog is shown', async () => {
  const invitation = { type: 'invite', username: 'reader', password: 'TemporaryPassword1!' };
  history.replaceState(null, '', '/#' + btoa(JSON.stringify(invitation)));
  const actor = userEvent.setup();
  render(<App />);
  await actor.click(await screen.findByRole('button', { name: 'Einladung / Reset öffnen' }));
  expect(
    await screen.findByRole('heading', { name: 'Bitte lege jetzt dein eigenes Passwort fest.' })
  ).toBeVisible();
  expect(location.hash).toBe('');
  expect(calls).not.toContain('/api/video/0');
  expect(screen.queryByRole('heading', { name: 'A walk' })).not.toBeInTheDocument();
});

test('a tombstone prunes the offline video and thumbnail and advances the watermark without decrypting it', async () => {
  const actor = await login();
  const namespace = `${config.instanceSalt}:u1:`;
  await waitFor(async () => expect(await cache.get(namespace + 'catalog')).toBeDefined());
  await cache.put(namespace + 'thumb:v1', new Uint8Array([1]));
  const tombstone = {
    ...video,
    deleted: true,
    title: '',
    description: '',
    meta: {},
    videoMimeType: '',
    thumbnailMimeType: '',
    recorded: '1970-01-01T00:00:00.000Z',
    lastModified: '2026-11-01T00:00:00.000Z',
    hmac: ''
  };
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify([tombstone])));
  vi.mocked(verify).mockClear();
  vi.mocked(decryptText).mockClear();
  await actor.click(screen.getByRole('button', { name: /Aktualisieren/ }));
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'A walk' })).not.toBeInTheDocument());
  expect(await cache.get(namespace + 'catalog')).toEqual({
    videos: [],
    since: String(Date.parse(tombstone.lastModified))
  });
  expect(await cache.get(namespace + 'thumb:v1')).toBeUndefined();
  expect(verify).not.toHaveBeenCalledWith(expect.objectContaining({ deleted: true }), expect.anything());
  expect(decryptText).not.toHaveBeenCalledWith('', expect.anything(), expect.anything(), expect.anything());
  expect(calls).not.toContain('/api/video/catalog');
});

test('worker failure messages acknowledge HTTP localhost support in both languages', async () => {
  const actor = userEvent.setup();
  render(<App />);
  await screen.findByRole('button', { name: 'Anmelden' });
  await act(() => window.dispatchEvent(new Event('vault:worker-error')));
  expect(screen.getByRole('status')).toHaveTextContent('HTTP auf localhost wird unterstützt.');
  await actor.click(screen.getByRole('button', { name: 'Sprache wechseln' }));
  expect(screen.getByRole('status')).toHaveTextContent('HTTP on localhost is supported.');
});


test.each([['Abmelden', '/api/logout'], ['Überall abmelden', '/api/logout-everywhere']])('revokes sessions through %s before showing login', async (label, path) => {
  const actor = await login();
  await actor.click(screen.getByRole('button', { name: 'Benutzermenü' }));
  await actor.click(screen.getByRole('button', { name: label }));
  await screen.findByRole('button', { name: 'Anmelden' });
  expect(calls).toContain(path);
  expect(localStorage.getItem(SESSION)).toBeNull();
});


test.each([[' reader ', 'reader'], ['reader\u00a0', 'reader'], ['  Reader Name  ', 'Reader Name']])('removes autofill whitespace before login and derives the proof from the same username: %j', async (value, expected) => {
  const actor = userEvent.setup();
  render(<App />);
  const input = await screen.findByLabelText('Benutzername');
  expect(input).toHaveAttribute('autocapitalize', 'none');
  expect(input).toHaveAttribute('autocorrect', 'off');
  expect(input).toHaveAttribute('spellcheck', 'false');
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
  expect(input).toHaveValue(expected);
  await actor.type(screen.getByLabelText('Passwort'), ' SomePassword1! ');
  await actor.click(screen.getByRole('button', { name: 'Anmelden' }));
  await screen.findByRole('heading', { name: 'A walk' });
  expect(loginHash).toHaveBeenCalledWith(' SomePassword1! ', expected, config.instanceSalt);
  const login = vi.mocked(fetch).mock.calls.find(([path]) => String(path) === '/login');
  expect(JSON.parse(String(login?.[1]?.body))).toEqual({ username: expected, loginHash: 'login-hash' });
});

test('also trims the actual form value when browser autofill bypasses React change events', async () => {
  const actor = userEvent.setup();
  render(<App />);
  const input = await screen.findByLabelText('Benutzername') as HTMLInputElement;
  await actor.type(screen.getByLabelText('Passwort'), 'SomePassword1!');
  input.value = ' reader ';
  fireEvent.submit(input.closest('form')!);
  await screen.findByRole('heading', { name: 'A walk' });
  expect(loginHash).toHaveBeenCalledWith('SomePassword1!', 'reader', config.instanceSalt);
  const login = vi.mocked(fetch).mock.calls.find(([path]) => String(path) === '/login');
  expect(JSON.parse(String(login?.[1]?.body)).username).toBe('reader');
});

test('another tab renewing the same session does not lock the archive or trigger renewal loops', async () => {
  await login();
  const previous = localStorage.getItem(SESSION)!;
  const next = JSON.stringify({ ...JSON.parse(previous), expiresAt: expiresAt + 1000 });
  calls.length = 0;
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: SESSION, oldValue: previous, newValue: next }));
  });
  expect(screen.getByRole('heading', { name: 'A walk' })).toBeVisible();
  expect(calls).not.toContain('/session');
  expect(screen.queryByRole('heading', { name: 'Archiv entsperren' })).not.toBeInTheDocument();
});

test('keeps favorite ids and sort order local and hides filters initially',async()=>{
  const actor=await login();
  expect(screen.getByRole('button',{name:'Filter'})).toHaveAttribute('aria-expanded','false');
  await actor.click(screen.getByRole('button',{name:'Favorit: A walk'}));
  await actor.click(screen.getByRole('button',{name:'Favoriten'}));
  await actor.selectOptions(screen.getByLabelText('Sortierung'),'-title');
  expect(localStorage.getItem(config.instanceSalt+':u1:favorites')).toBe('["v1"]');
  expect(localStorage.getItem(config.instanceSalt+':u1:order')).toBe('-title');
  await actor.click(screen.getByRole('button',{name:'Favorit: A walk'}));
  expect(screen.getByText('Keine passenden Videos')).toBeVisible();
});
