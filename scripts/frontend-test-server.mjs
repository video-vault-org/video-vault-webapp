// Isolated integration fixture: temporary storage, in-memory DB, no production config or secrets.
import { mkdtemp, writeFile, readFile, rm, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { createCipheriv, createHmac, randomBytes } from 'node:crypto';
import { InMemoryDatabaseAdapter } from '../built/lib/db/adapters/InMemoryDatabaseAdapter.js';
import { InMemoryStorageAdapter } from '../built/lib/storage/adapters/InMemoryStorageAdapter.js';
import { StorageWrapper } from '../built/lib/storage/StorageWrapper.js';
import { AuthService } from '../built/lib/service/AuthService.js';
import { UserService } from '../built/lib/service/UserService.js';
import { VideoService } from '../built/lib/service/VideoService.js';
import { CommentService } from '../built/lib/service/CommentService.js';
import { createApp } from '../built/lib/http/app.js';
import { prepareFrontend } from '../built/lib/images/index.js';
import { deriveKey } from '../built/lib/util/deriveKey.js';

const root = resolve(import.meta.dirname, '..'),
  directory = await mkdtemp(join(tmpdir(), 'vault-browser-'));

const db = new InMemoryDatabaseAdapter(),
  adapter = new InMemoryStorageAdapter(),
  users = new UserService(db),
  salt = 'ab'.repeat(32),
  password = 'VaultTesting123!',
  master = randomBytes(32),
  authKey = randomBytes(32);

const canonical = (v) =>
  v === null || typeof v !== 'object'
    ? JSON.stringify(v)
    : Array.isArray(v)
      ? `[${v.map(canonical).join(',')}]`
      : `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
          .join(',')}}`;

const wrap = function (data, k) {
  const cipher = createCipheriv('id-aes256-wrap', k, Buffer.alloc(8, 0xa6));
  return Buffer.concat([cipher.update(data), cipher.final()]);
};

const encrypt = function (data, context, identity) {
  const key = randomBytes(32),
    count = Math.max(1, Math.ceil(data.length / 34816));
  /** @type {Buffer[]} */
  const parts = [wrap(key, master)];

  for (let i = 0; i < count; i++) {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(canonical({ version: 1, context, identity, chunkIndex: i, chunkCount: count })));
    parts.push(iv, cipher.update(data.subarray(i * 34816, (i + 1) * 34816)), cipher.final(), cipher.getAuthTag());
  }
  return Buffer.concat(parts);
};

for (const username of ['admin', 'reader', 'deletion-reader']) {
  const passwordKeySalt = randomBytes(32),
    passwordKey = await deriveKey(password, passwordKeySalt);
  await users.createUser({
    userId: username,
    username,
    displayName: username === 'admin' ? 'Alex Morgan' : username === 'reader' ? 'Sam Reader' : 'Deletion Test User',
    loginHash: (await deriveKey(password, salt + username)).toString('base64'),
    passwordKeySalt: passwordKeySalt.toString('base64'),
    userKey: Buffer.concat([wrap(master, passwordKey), wrap(authKey, passwordKey)]).toString('base64'),
    admin: username === 'admin',
    editor: username === 'admin',
    moderator: username === 'admin'
  });
}

const sample = await readFile(join(root, 'frontend/e2e/fixtures/sample.mp4')),
  thumbnail = await readFile(join(root, 'logo.png'));
/** @type {Array<[string, string, string, string, string[]]>} */
const videoFixtures = [
  ['v1', 'Ein Sommer am See', 'Ein stiller Morgen, warmes Licht und das Wasser vor uns. Erinnerungen an einen gemeinsamen Sommer.', '2026-08-12', ['Familie', 'Freunde']],
  ['v2', 'Unterwegs in den Bergen', 'Zwischen Gipfeln und Wolken: unser Wochenende im Grünen.', '2026-07-24', ['Freunde']],
  ['v3', 'Ein Abend im Garten', 'Gutes Essen, lange Gespräche und ein ganz besonderer Abend.', '2026-06-09', ['Familie']]
];

/** @type {Array<['video' | 'thumbnail', Buffer]>} */
const fileFixtures = [
  ['video', sample],
  ['thumbnail', thumbnail]
];

for (const [id, title, description, date, people] of videoFixtures) {
  const item = {
    deleted: false,
    videoId: id,
    title: encrypt(Buffer.from(title), 'title', id).toString('base64'),
    description: encrypt(Buffer.from(description), 'description', id).toString('base64'),
    meta: { people },
    recorded: new Date(date).toISOString(),
    lastModified: new Date(date).toISOString(),
    videoMimeType: 'video/mp4',
    thumbnailMimeType: 'image/png'
  };
  const hmac = createHmac('sha256', authKey)
    .update(canonical({ ...item, title: item.title.length, description: item.description.length }))
    .digest('base64');
  await db.postVideo({ ...item, hmac, recorded: new Date(item.recorded), lastModified: new Date(item.lastModified) });
  for (const [kind, raw] of fileFixtures) {
    const path = join(directory, `${id}.${kind}`);
    await writeFile(path, encrypt(raw, kind, `${id}.${kind}`));
    await adapter.save(path, `${id}.${kind}`);
  }
}

const staticDirectory = join(directory, 'public');
const imageDirectory = join(directory, 'img');
await cp(join(root, 'public'), staticDirectory, { recursive: true });
await cp(join(root, 'img'), imageDirectory, { recursive: true });
for (const name of ['logo.png', 'icon-32.png', 'icon-192.png', 'icon-512.png']) {
  await cp(join(imageDirectory, `default.${name === 'logo.png' ? 'icon-32.png' : name}`), join(imageDirectory, `fm.${name}`));
}
const auth = new AuthService(db);
await auth.initialize();
const createFixtureApp = async function (prefix) {
  const frontend = await prepareFrontend({ staticDirectory, imageDirectory, prefix, title: 'Our private archive' });
  const next = createApp(
    { auth, users, videos: new VideoService(new StorageWrapper(adapter, { temporaryDirectory: directory }), db), comments: new CommentService(db) },
    {
      instanceSalt: salt,
      insecureLocalCookies: true,
      staticDirectory,
      frontend,
      temporaryDirectory: directory,
      appConfig: { title: 'Our private archive' },
      metaConfig: {
        recorded: { withTime: false, useAsFilter: true },
        fields: [
          { key: 'people', name: { de: 'Personen', en: 'People' }, type: 'text', multiple: true, required: true, showInDetails: true, useAsFilter: true },
          { key: 'category', name: { de: 'Kategorie', en: 'Category' }, type: 'text', multiple: false, required: false, showInDetails: true, useAsFilter: true, options: ['Family', 'Travel'] },
          { key: 'tags', name: { de: 'Schlagwörter', en: 'Tags' }, type: 'text', multiple: true, required: false, showInDetails: true, useAsFilter: true, options: ['Holiday', 'Friends'] }
        ],
        sorting: [
          { source: 'recorded', direction: 'desc' },
          { source: 'title', direction: 'asc' }
        ]
      },
      logger: false
    }
  );

  // Simulate an application restart with fresh, immutable branding snapshots.
  // The outer listener stays open so browser update tests keep the same origin.
  next.post('/__test/images/:prefix', async (request, reply) => {
    const { prefix } = /** @type {{ prefix: string }} */ (request.params);
    if (!['default', 'fm'].includes(prefix)) throw new Error('Unknown test image set');
    const replacement = await createFixtureApp(prefix);
    const previous = app;
    app = replacement.app;
    reply.raw.once('finish', () => {
      void previous.close();
    });
    return { version: replacement.version };
  });

  await next.ready();
  return { app: next, version: frontend.version };
};

let { app } = await createFixtureApp('default');
const server = createServer((request, response) => app.routing(request, response));
await new Promise((resolve) => server.listen(Number(process.env.FRONTEND_TEST_PORT ?? 4217), '127.0.0.1', resolve));

for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, async () => {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    await app.close();
    await rm(directory, { recursive: true, force: true });
    process.exit(0);
  });
