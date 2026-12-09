import { mkdtemp, mkdir, writeFile, rm, chmod, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createApp } from '@/http/app';
import { loadFrontendSecurity } from '@/http/frontendSecurity';
import { prepareFrontend } from '@/images';

const digest = (bytes: string) => `sha256-${createHash('sha256').update(bytes).digest('base64')}`;

describe('verified frontend and strict CSP', () => {
  let directory: string;
  const script = 'globalThis.trusted = true;';
  const template = "self.version = '__VIDEOVAULT_IMAGES_VERSION__';";
  const html = `<script type="module" src="/assets/app.js" integrity="${digest(script)}"></script>`;
  const manifest = { version: 1, entry: '/assets/app.js', files: { '/assets/app.js': digest(script), '/.sw.template.js': digest(template) } };

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'vault-frontend-security-'));
    await mkdir(join(directory, 'assets'));
    await writeFile(join(directory, 'index.html'), html);
    await writeFile(join(directory, 'assets/app.js'), script);
    await writeFile(join(directory, '.sw.template.js'), template);
    await writeFile(join(directory, 'sw.js'), template.replace('__VIDEOVAULT_IMAGES_VERSION__', 'a'.repeat(64)));
    await writeFile(join(directory, '.frontend-integrity.json'), JSON.stringify(manifest));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  test('permits only the integrity-pinned entry and stores verified immutable bytes', async () => {
    const loaded = await loadFrontendSecurity(directory, html);
    expect(loaded.policy).toContain(`script-src '${digest(script)}' 'strict-dynamic' 'wasm-unsafe-eval'`);
    expect(loaded.policy).toContain("script-src-attr 'none'");
    expect(loaded.policy).not.toContain("script-src 'self'");
    expect(loaded.policy).not.toContain("'unsafe-eval'");
    expect(loaded.policy).toContain("frame-ancestors 'none'");
    await writeFile(join(directory, 'assets/app.js'), 'globalThis.compromised = true;');
    expect(loaded.assets.get('/assets/app.js')?.toString()).toBe(script);
    await expect(loadFrontendSecurity(directory, html)).rejects.toThrow('integrity check failed');
  });

  test('HTTP serves only verified assets and sets restrictive page headers', async () => {
    const services = {
      auth: { findSession: jest.fn(), authorize: jest.fn(), watchTransfers: jest.fn().mockReturnValue(jest.fn()), watchSessionRenewals: jest.fn().mockReturnValue(jest.fn()), renewSession: jest.fn(async () => Date.now() + 3600_000) },
      users: {},
      videos: {},
      comments: {}
    } as unknown as Parameters<typeof createApp>[0];
    const app = createApp(services, { staticDirectory: directory, temporaryDirectory: directory, instanceSalt: 'ab'.repeat(32), logger: false });
    try {
      await app.ready();
      const page = await app.inject('/');
      expect(page.statusCode).toBe(200);
      expect(page.headers['content-security-policy']).toContain("'strict-dynamic'");
      expect(page.headers['referrer-policy']).toBe('no-referrer');
      expect(page.headers['x-content-type-options']).toBe('nosniff');
      await writeFile(join(directory, 'assets/app.js'), 'compromised();');
      await writeFile(join(directory, 'assets/unapproved.js'), 'injected();');
      expect((await app.inject('/assets/app.js')).body).toBe(script);
      expect((await app.inject('/assets/unapproved.js')).statusCode).toBe(404);
      expect((await app.inject('/.frontend-integrity.json')).statusCode).toBe(404);
      const rebranded = template.replace('__VIDEOVAULT_IMAGES_VERSION__', 'b'.repeat(64));
      await writeFile(join(directory, 'sw.js'), rebranded);
      expect((await app.inject('/sw.js')).body).toBe(template);
      await writeFile(join(directory, 'sw.js'), 'malicious();');
      expect((await app.inject('/sw.js')).body).toBe(template);
      await rm(join(directory, 'sw.js'));
      expect((await app.inject('/sw.js')).body).toBe(template);
    } finally {
      await app.close();
    }
  });

  test.each(['assets/app.js', '.sw.template.js'])('rejects modification of %s before startup', async (path) => {
    await writeFile(join(directory, path), 'malicious();');
    await expect(loadFrontendSecurity(directory, html)).rejects.toThrow(/integrity check failed/);
  });

  test('generates the worker from verified bytes and validates the branding version', async () => {
    await rm(join(directory, 'sw.js'));
    const loaded = await loadFrontendSecurity(directory, html, 'b'.repeat(64));
    expect(loaded.assets.get('/sw.js')?.toString()).toBe(template.replace('__VIDEOVAULT_IMAGES_VERSION__', 'b'.repeat(64)));
    await expect(loadFrontendSecurity(directory, html, "';injected();'")).rejects.toThrow('branding version');
    await writeFile(join(directory, '.sw.template.js'), 'missing marker');
    await writeFile(join(directory, '.frontend-integrity.json'), JSON.stringify({ ...manifest, files: { ...manifest.files, '/.sw.template.js': digest('missing marker') } }));
    await expect(loadFrontendSecurity(directory, html, 'b'.repeat(64))).rejects.toThrow('template is invalid');
  });

  test('serves prepared titles, images and worker bytes unchanged until restart, including HEAD', async () => {
    const services = {
      auth: { watchTransfers: jest.fn().mockReturnValue(jest.fn()), watchSessionRenewals: jest.fn().mockReturnValue(jest.fn()) },
      users: {},
      videos: {},
      comments: {}
    } as unknown as Parameters<typeof createApp>[0];
    const frontend = {
      html: '<title>Private archive</title>' + html,
      images: new Map([
        ['/logo.png', Buffer.from('selected')],
        ['/videovault-logo.png', Buffer.from('original')]
      ]),
      version: 'c'.repeat(64)
    };
    const app = createApp(services, { frontend, staticDirectory: directory, temporaryDirectory: directory, instanceSalt: 'ab'.repeat(32), logger: false });
    try {
      await app.ready();
      await writeFile(join(directory, 'index.html'), 'replaced HTML');
      await writeFile(join(directory, 'logo.png'), 'replaced image');
      await writeFile(join(directory, '.sw.template.js'), 'replaced template');
      expect((await app.inject('/')).body).toContain('<title>Private archive</title>');
      for (const [path, content] of frontend.images) {
        const response = await app.inject(path);
        expect(response.body).toBe(content.toString());
        expect(response.headers['content-type']).toBe('image/png');
        expect(response.headers['cache-control']).toBe('no-cache');
        const head = await app.inject({ method: 'HEAD', url: path });
        expect(head.statusCode).toBe(200);
        expect(Number(head.headers['content-length'])).toBe(content.length);
        expect(head.body).toBe('');
      }
      const worker = await app.inject('/sw.js');
      expect(worker.body).toBe(template.replace('__VIDEOVAULT_IMAGES_VERSION__', frontend.version));
      expect(worker.headers['cache-control']).toBe('no-cache');
    } finally {
      await app.close();
    }
  });

  test('starts with read-only public files and image sources without changing build output', async () => {
    const imageDirectory = join(directory, 'img');
    await mkdir(imageDirectory);
    for (const name of ['logo.png', 'icon-32.png', 'icon-192.png', 'icon-512.png']) {
      await writeFile(join(imageDirectory, `default.${name}`), name);
      await chmod(join(imageDirectory, `default.${name}`), 0o444);
    }
    const originalHtml = '<title>VideoVault</title>' + html;
    await writeFile(join(directory, 'index.html'), originalHtml);
    const paths = ['index.html', 'sw.js', '.sw.template.js', '.frontend-integrity.json', 'assets/app.js'];
    for (const path of paths) await chmod(join(directory, path), 0o444);
    await chmod(join(directory, 'assets'), 0o555);
    await chmod(imageDirectory, 0o555);
    await chmod(directory, 0o555);
    let app: ReturnType<typeof createApp> | undefined;
    try {
      const frontend = await prepareFrontend({ staticDirectory: directory, imageDirectory, prefix: 'default', title: 'Private archive' });
      const services = { auth: { watchTransfers: jest.fn().mockReturnValue(jest.fn()), watchSessionRenewals: jest.fn().mockReturnValue(jest.fn()) }, users: {}, videos: {}, comments: {} } as unknown as Parameters<typeof createApp>[0];
      app = createApp(services, { frontend, staticDirectory: directory, temporaryDirectory: directory, instanceSalt: 'ab'.repeat(32), logger: false });
      await app.ready();
      expect((await app.inject('/')).body).toContain('<title>Private archive</title>');
      expect((await app.inject('/logo.png')).body).toBe('logo.png');
      expect((await app.inject('/sw.js')).body).toContain(frontend.version);
      expect(await readFile(join(directory, 'index.html'), 'utf8')).toBe(originalHtml);
      expect(await readFile(join(directory, 'sw.js'), 'utf8')).toBe(template.replace('__VIDEOVAULT_IMAGES_VERSION__', 'a'.repeat(64)));
    } finally {
      await app?.close();
      await chmod(directory, 0o755);
      await chmod(join(directory, 'assets'), 0o755);
      await chmod(imageDirectory, 0o755);
    }
  });

  test('excludes pages, assets, API responses and errors from search indexing, including HEAD responses', async () => {
    await writeFile(join(directory, 'static.txt'), 'Public file');
    const services = {
      auth: { findSession: jest.fn(), authorize: jest.fn(), watchTransfers: jest.fn().mockReturnValue(jest.fn()), watchSessionRenewals: jest.fn().mockReturnValue(jest.fn()), renewSession: jest.fn(async () => Date.now() + 3600_000) },
      users: {},
      videos: {},
      comments: {}
    } as unknown as Parameters<typeof createApp>[0];
    const app = createApp(services, { staticDirectory: directory, temporaryDirectory: directory, instanceSalt: 'ab'.repeat(32), logger: false });
    try {
      await app.ready();
      for (const [url, status] of [
        ['/', 200],
        ['/index.html', 200],
        ['/assets/app.js', 200],
        ['/static.txt', 200],
        ['/sw.js', 200],
        ['/bootstrap', 200],
        ['/docs/', 200],
        ['/docs/json', 200],
        ['/api/user/me', 401],
        ['/missing', 404]
      ] as const) {
        for (const method of ['GET', 'HEAD'] as const) {
          const response = await app.inject({ method, url });
          expect({ method, url, status: response.statusCode, robots: response.headers['x-robots-tag'] }).toEqual({ method, url, status, robots: 'noindex, nofollow, noimageindex' });
        }
      }
    } finally {
      await app.close();
    }
  });

  test('rejects executable pages without their manifest or SRI entry', async () => {
    // noinspection HtmlUnknownTarget
    await expect(loadFrontendSecurity(directory, '<script src="/assets/app.js"></script>')).rejects.toThrow('entry HTML');
    await expect(loadFrontendSecurity(directory, html + '<script>alert(1)</script>')).rejects.toThrow('entry HTML');
    await rm(join(directory, '.frontend-integrity.json'));
    await expect(loadFrontendSecurity(directory, html)).rejects.toThrow('integrity manifest');
    expect((await loadFrontendSecurity(directory, '<h1>Static page</h1>')).policy).toContain("script-src 'none'");
  });

  test.each(['../private', '/assets/../private', '/assets/sub/file.js', '/.other.js'])('rejects invalid manifest paths: %s', async (path) => {
    await writeFile(join(directory, '.frontend-integrity.json'), JSON.stringify({ ...manifest, files: { ...manifest.files, [path]: digest('x') } }));
    await expect(loadFrontendSecurity(directory, html)).rejects.toThrow('integrity entry');
  });
});
