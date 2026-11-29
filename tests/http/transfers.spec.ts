import { FastifyInstance } from 'fastify';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '@/http/app';
import { TransferStore } from '@/http/transfers';
import { UPLOAD_PART_BYTES } from '@/http/uploads';
import { AuthService } from '@/service/AuthService';
import { UserService } from '@/service/UserService';
import { VideoService } from '@/service/VideoService';
import { CommentService } from '@/service/CommentService';
import { InMemoryDatabaseAdapter } from '@/db/adapters/InMemoryDatabaseAdapter';
import { InMemoryStorageAdapter } from '@/storage/adapters/InMemoryStorageAdapter';
import { StorageWrapper } from '@/storage/StorageWrapper';
import { hashPassword } from '@/util/password';

describe('session-bound media transfers', () => {
  let app: FastifyInstance, db: InMemoryDatabaseAdapter, auth: AuthService, users: UserService, videos: VideoService;
  let directory: string, passwordHash: string, sessionId: string, headers: Record<string, string>;

  beforeAll(async () => {
    passwordHash = await hashPassword('proof');
  });

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'vault-transfers-'));
    await writeFile(join(directory, 'index.html'), '<title>Test</title>');
    await writeFile(join(directory, 'seed'), Buffer.from([0, 1, 2, 3, 4]));
    db = new InMemoryDatabaseAdapter();
    await db.createUser({ userId: 'u', username: 'alice', displayName: 'Alice', loginHash: passwordHash, userKey: 'wrapped', passwordKeySalt: 'salt', admin: true, editor: true, moderator: true });
    await db.postVideo({ deleted: false, videoId: 'v', title: 'ciphertext', description: 'ciphertext', meta: {}, recorded: new Date(0), lastModified: new Date(1), hmac: 'hmac', videoMimeType: 'video/mp4', thumbnailMimeType: 'image/png' });
    const storage = new InMemoryStorageAdapter();
    await storage.save(join(directory, 'seed'), 'v.video');
    auth = new AuthService(db);
    await auth.initialize();
    sessionId = (await auth.login({ username: 'alice', loginHash: 'proof' }))!;
    headers = { cookie: `__Host-videovault-session=${sessionId}`, 'x-csrf-token': auth.csrfToken(sessionId) };
    users = new UserService(db);
    videos = new VideoService(new StorageWrapper(storage, { temporaryDirectory: directory }), db);
    app = createApp({ auth, users, videos, comments: new CommentService(db) }, { instanceSalt: 'ab'.repeat(32), staticDirectory: directory, temporaryDirectory: directory, logger: false });
    await app.ready();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });

  const download = async function () {
    const response = await app.inject({ method: 'HEAD', url: '/api/video/file/v', headers });
    expect(response.statusCode).toBe(200);
    return { ...headers, 'x-video-transfer': String(response.headers['x-video-transfer']), range: 'bytes=1-3' };
  };

  const reads = function () {
    return [jest.spyOn(db, 'findSessionById'), jest.spyOn(db, 'findOneUserByUserId'), jest.spyOn(db, 'findSessionVersionByUserId'), jest.spyOn(db, 'findOneVideoByVideoId')];
  };

  test('checks the session and video once; subsequent ranges and key reads perform zero database reads', async () => {
    const queries = reads();
    const transfer = await download();
    for (const query of queries) expect(query).toHaveBeenCalledTimes(1);
    for (const query of queries) query.mockClear();
    for (const range of ['bytes=0-0', 'bytes=1-3', 'bytes=3-4']) {
      const response = await app.inject({ url: '/api/video/file/v', headers: { ...transfer, range } });
      expect(response.statusCode).toBe(206);
    }
    for (const query of queries) expect(query).not.toHaveBeenCalled();
  });

  test('transfer IDs require the exact session, resource, operation and permitted endpoint', async () => {
    const transfer = await download();
    expect((await app.inject({ url: '/api/video/file/v', headers: { ...transfer, cookie: '' } })).statusCode).toBe(401);
    const other = (await auth.login({ username: 'alice', loginHash: 'proof' }))!;
    expect((await app.inject({ url: '/api/video/file/v', headers: { ...transfer, cookie: `__Host-videovault-session=${other}` } })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/video/file/other', headers: transfer })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/user/me', headers: transfer })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url: `/api/video/upload/v/${transfer['x-video-transfer']}/video?offset=0`, headers: { ...transfer, 'content-type': 'application/octet-stream' }, payload: Buffer.from([1]) })).statusCode).toBe(403);
  });

  test('session expiry rejects further packets without querying DynamoDB or extending the session', async () => {
    const session = await auth.findSession({ sessionId });
    const transfer = await download();
    const queries = reads();
    jest.spyOn(Date, 'now').mockReturnValue(session!.expiresAt);
    expect((await app.inject({ url: '/api/video/file/v', headers: transfer })).statusCode).toBe(401);
    for (const query of queries) expect(query).not.toHaveBeenCalled();
  });

  test.each(['logout', 'everywhere', 'delete-user', 'password', 'username', 'editor', 'delete-video', 'replace-file'])('%s invalidates previously authorized transfers through service calls', async (operation) => {
    const transfer = await download();
    switch (operation) {
      case 'logout':
        await auth.logout({ sessionId });
        break;
      case 'everywhere':
        await auth.logoutEverywhere({ userId: 'u' });
        break;
      case 'delete-user':
        await users.deleteUser({ userId: 'u' });
        break;
      case 'password':
        await users.changeUsersPassword({ userId: 'u', loginHash: 'new', passwordKeySalt: 'salt', userKey: 'wrapped' });
        break;
      case 'username':
        await users.changeUsersUsername({ userId: 'u', username: 'new-name', loginHash: 'new' });
        break;
      case 'editor':
        await users.changeUsersEditorRole({ userId: 'u', editor: false });
        break;
      case 'delete-video':
        await videos.deleteVideo({ videoId: 'v', lastModified: new Date(2) });
        break;
      case 'replace-file':
        await writeFile(join(directory, 'v.video'), Buffer.from([5, 6, 7]));
        await videos.changeVideosFiles({ videoId: 'v', videoMimeType: 'video/mp4', lastModified: new Date(2), hmac: 'new' });
        break;
    }
    expect((await app.inject({ url: '/api/video/file/v', headers: transfer })).statusCode).toBe(409);
  });

  test.each(['admin', 'moderator'] as const)('%s role changes preserve active uploads/downloads while regular requests see the current role', async (role) => {
    const transfer = await download();
    const start = await app.inject({ method: 'POST', url: '/api/video/upload/v/start', headers, payload: { files: [{ kind: 'video', size: 1 }] } });
    expect(start.statusCode).toBe(201);
    const uploadId = start.json().uploadId;
    if (role === 'admin') await users.changeUsersAdminRole({ userId: 'u', admin: false });
    else await users.changeUsersModeratorRole({ userId: 'u', moderator: false });
    expect((await app.inject({ url: '/api/video/file/v', headers: transfer })).statusCode).toBe(206);
    const packet = await app.inject({ method: 'PUT', url: `/api/video/upload/v/${uploadId}/video?offset=0`, headers: { ...headers, 'x-video-transfer': uploadId, 'content-type': 'application/octet-stream' }, payload: Buffer.from([1]) });
    expect(packet.statusCode).toBe(200);
    expect((await app.inject({ url: '/api/user/me', headers })).json()[role]).toBe(false);
  });

  test('logging out one session preserves transfers belonging to another session', async () => {
    const transfer = await download();
    const other = (await auth.login({ username: 'alice', loginHash: 'proof' }))!;
    await auth.logout({ sessionId: other });
    expect((await app.inject({ url: '/api/video/file/v', headers: transfer })).statusCode).toBe(206);
  });

  test('packet uploads check the database only on start and continue to enforce CSRF, declared sizes and offsets', async () => {
    const queries = reads();
    const start = await app.inject({ method: 'POST', url: '/api/video/upload/v/start', headers, payload: { files: [{ kind: 'video', size: 3 }] } });
    expect(start.statusCode).toBe(201);
    const { uploadId, maxPartBytes } = start.json();
    expect(maxPartBytes).toBe(120 * (34 * 1024 + 28));
    expect(maxPartBytes).toBe(UPLOAD_PART_BYTES);
    for (const query of queries) {
      expect(query).toHaveBeenCalledTimes(1);
      query.mockClear();
    }
    const uploadHeaders = { ...headers, 'x-video-transfer': uploadId, 'content-type': 'application/octet-stream' };
    const url = `/api/video/upload/v/${uploadId}/video?offset=0`;
    expect((await app.inject({ method: 'PUT', url, headers: { ...uploadHeaders, 'x-csrf-token': 'wrong' }, payload: Buffer.from([1, 2, 3]) })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url, headers: uploadHeaders, payload: Buffer.from([1, 2, 3, 4]) })).statusCode).toBe(413);
    expect((await app.inject({ method: 'PUT', url, headers: uploadHeaders, payload: Buffer.from([1, 2, 3]) })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url, headers: uploadHeaders, payload: Buffer.from([1, 2, 3]) })).statusCode).toBe(200);
    const transferHeaders = { ...headers, 'x-video-transfer': uploadId };
    expect((await app.inject({ method: 'POST', url: `/api/video/upload/v/${uploadId}/complete`, headers: transferHeaders })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/api/video/upload/v/${uploadId}`, headers: transferHeaders })).statusCode).toBe(204);
    for (const query of queries) expect(query).not.toHaveBeenCalled();
    expect((await app.inject({ method: 'PUT', url, headers: uploadHeaders, payload: Buffer.from([1, 2, 3]) })).statusCode).toBe(409);
    expect((await app.inject({ method: 'PATCH', url: '/api/video/change/title/v', headers, payload: { title: 'new', lastModified: new Date(3).toISOString(), hmac: 'new' } })).statusCode).toBe(204);
    expect(queries[0]).toHaveBeenCalledTimes(1);
  });

  test('an invalidation during transfer initialization cannot publish a stale authorization', async () => {
    const original = videos.videoFileSize.bind(videos);
    jest.spyOn(videos, 'videoFileSize').mockImplementation(async (params) => {
      await auth.logout({ sessionId });
      return original(params);
    });
    expect((await app.inject({ method: 'HEAD', url: '/api/video/file/v', headers })).statusCode).toBe(409);
  });

  test('revocation during an asynchronous file read prevents sending the buffered response', async () => {
    const transfer = await download();
    const read = videos.readVideoFileRange.bind(videos);
    jest.spyOn(videos, 'readVideoFileRange').mockImplementation(async (params) => {
      const result = await read(params);
      await auth.logout({ sessionId });
      return result;
    });
    expect((await app.inject({ url: '/api/video/file/v', headers: transfer })).statusCode).toBe(409);
  });

  test('restarting the HTTP server drops contexts while the persistent session can initialize a new transfer', async () => {
    const transfer = await download();
    await app.close();
    app = createApp({ auth, users, videos, comments: new CommentService(db) }, { instanceSalt: 'ab'.repeat(32), staticDirectory: directory, temporaryDirectory: directory, logger: false });
    await app.ready();
    expect((await app.inject({ url: '/api/video/file/v', headers: transfer })).statusCode).toBe(409);
    expect((await app.inject({ url: '/api/video/file/v', headers: await download() })).statusCode).toBe(206);
  });

  test('expired sessions cannot append upload packets through their cached authorization', async () => {
    const session = await auth.findSession({ sessionId });
    const start = await app.inject({ method: 'POST', url: '/api/video/upload/v/start', headers, payload: { files: [{ kind: 'video', size: 1 }] } });
    const uploadId = start.json().uploadId;
    jest.spyOn(Date, 'now').mockReturnValue(session!.expiresAt);
    const result = await app.inject({ method: 'PUT', url: `/api/video/upload/v/${uploadId}/video?offset=0`, headers: { ...headers, 'x-video-transfer': uploadId, 'content-type': 'application/octet-stream' }, payload: Buffer.from([1]) });
    expect(result.statusCode).toBe(401);
  });

  test('transfer invalidation listeners can unsubscribe without changing persistent logout behavior', async () => {
    const listener = jest.fn();
    const unsubscribe = auth.watchTransfers(listener);
    await auth.logoutEverywhere({ userId: 'other' });
    expect(listener.mock.calls).toEqual([
      [{ userId: 'other' }, true],
      [{ userId: 'other' }, false]
    ]);
    unsubscribe();
    listener.mockClear();
    await auth.logoutEverywhere({ userId: 'other' });
    expect(listener).not.toHaveBeenCalled();
  });

  test('failed mutations also invalidate affected transfers', async () => {
    const transfer = await download();
    jest.spyOn(db, 'changeUsersEditorRoleByUserId').mockRejectedValueOnce(new Error('write failed'));
    await expect(users.changeUsersEditorRole({ userId: 'u', editor: false })).rejects.toThrow('write failed');
    expect((await app.inject({ url: '/api/video/file/v', headers: transfer })).statusCode).toBe(409);
  });
});

describe('transfer store lifecycle', () => {
  test('rejects starts during mutations, removes expired contexts and clears its interval on close', () => {
    jest.useFakeTimers();
    const store = new TransferStore();
    const input = { session: { user: { userId: 'u' } as never, expiresAt: Date.now() + 1000, csrfToken: 'csrf' }, sessionId: 'session', videoId: 'v', kind: 'download' as const, revision: 0 };
    try {
      const id = store.create(input);
      store.invalidate({ userId: 'other' }, true);
      expect(() => store.create({ ...input, revision: store.revision })).toThrow('authorization changed');
      store.invalidate({ userId: 'other' }, false);
      expect(store.get(id, 'session', 'v', 'download').session.expiresAt).toBe(input.session.expiresAt);
      jest.advanceTimersByTime(60_000);
      expect(() => store.get(id, 'session', 'v', 'download')).toThrow('expired');
    } finally {
      store.close();
      expect(jest.getTimerCount()).toBe(0);
      jest.useRealTimers();
    }
  });
});
