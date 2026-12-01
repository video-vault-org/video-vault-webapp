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

  test('regular requests and /session renew cookies, persistence and existing transfer deadlines, but ranges do not', async () => {
    const initial = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(initial);
    const renewal = jest.spyOn(db, 'renewSessionById');
    const transfer = await download();
    expect(renewal).toHaveBeenLastCalledWith(expect.objectContaining({ now: initial, expiresAt: initial + 3600_000 }));
    renewal.mockClear();
    clock.mockReturnValue(initial + 10_000);
    const packet = await app.inject({ url: '/api/video/file/v', headers: transfer });
    expect(packet.statusCode).toBe(206);
    expect(packet.headers['set-cookie']).toBeUndefined();
    expect(packet.headers['x-session-expires-at']).toBeUndefined();
    expect(renewal).not.toHaveBeenCalled();
    const regular = await app.inject({ url: '/api/user/me', headers });
    expect(regular.statusCode).toBe(200);
    expect(regular.headers['x-session-expires-at']).toBe(String(initial + 3610_000));
    expect(String(regular.headers['set-cookie'])).toContain(`__Host-videovault-session=${sessionId}`);
    expect(String(regular.headers['set-cookie'])).toContain('Max-Age=3600');
    clock.mockReturnValue(initial + 3600_001);
    expect((await app.inject({ url: '/api/video/file/v', headers: transfer })).statusCode).toBe(206);
    const session = await app.inject({ url: '/session', headers });
    expect(session.json()).toMatchObject({ authenticated: true, expiresAt: initial + 7200_001 });
    clock.mockReturnValue(initial + 7200_001);
    expect((await app.inject({ url: '/api/video/file/v', headers: transfer })).statusCode).toBe(401);
  });

  test('a fresh download start after 55 minutes renews expiry and ranges remain valid beyond the original deadline without database access', async () => {
    const initial = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(initial);
    await download();
    clock.mockReturnValue(initial + 55 * 60_000);
    const queries = reads();
    const renewal = jest.spyOn(db, 'renewSessionById');
    const transfer = await download();
    expect(renewal).toHaveBeenLastCalledWith(expect.objectContaining({ expiresAt: initial + 115 * 60_000 }));
    for (const query of queries) {
      expect(query).toHaveBeenCalledTimes(1);
      query.mockClear();
    }
    renewal.mockClear();
    clock.mockReturnValue(initial + 65 * 60_000);
    expect((await app.inject({ url: '/api/video/file/v', headers: transfer })).statusCode).toBe(206);
    for (const query of queries) expect(query).not.toHaveBeenCalled();
    expect(renewal).not.toHaveBeenCalled();
    clock.mockReturnValue(initial + 115 * 60_000);
    expect((await app.inject({ method: 'HEAD', url: '/api/video/file/v', headers })).statusCode).toBe(401);
    expect(renewal).not.toHaveBeenCalled();
  });

  test('upload start, completion and file submit renew TTL, but upload packets perform no renewal writes', async () => {
    const initial = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(initial);
    const renewal = jest.spyOn(db, 'renewSessionById');
    const start = await app.inject({ method: 'POST', url: '/api/video/upload/v/start', headers, payload: { files: [{ kind: 'video', size: 1 }] } });
    expect(start.statusCode).toBe(201);
    const uploadId = start.json().uploadId;
    expect(renewal).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(initial + 10_000);
    const packet = await app.inject({ method: 'PUT', url: `/api/video/upload/v/${uploadId}/video?offset=0`, headers: { ...headers, 'x-video-transfer': uploadId, 'content-type': 'application/octet-stream' }, payload: Buffer.from([1]) });
    expect(packet.statusCode).toBe(200);
    expect(renewal).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(initial + 20_000);
    expect((await app.inject({ method: 'POST', url: `/api/video/upload/v/${uploadId}/complete`, headers: { ...headers, 'x-video-transfer': uploadId } })).statusCode).toBe(204);
    expect(renewal).toHaveBeenLastCalledWith(expect.objectContaining({ expiresAt: initial + 3620_000 }));
    clock.mockReturnValue(initial + 30_000);
    expect((await app.inject({ method: 'PATCH', url: '/api/video/change/files/v', headers, payload: { videoMimeType: 'video/mp4', lastModified: new Date(initial + 30_000).toISOString(), hmac: 'new' } })).statusCode).toBe(204);
    expect(renewal).toHaveBeenLastCalledWith(expect.objectContaining({ expiresAt: initial + 3630_000 }));
  });

  test('public assets/bootstrap and rejected CSRF requests do not refresh sessions', async () => {
    const renewal = jest.spyOn(db, 'renewSessionById');
    expect((await app.inject({ url: '/bootstrap', headers })).statusCode).toBe(200);
    expect((await app.inject({ url: '/', headers })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/logout', headers: { ...headers, 'x-csrf-token': 'wrong' } })).statusCode).toBe(403);
    expect(renewal).not.toHaveBeenCalled();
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
    const transfer = await download();
    const session = await auth.findSession({ sessionId });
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
    const start = await app.inject({ method: 'POST', url: '/api/video/upload/v/start', headers, payload: { files: [{ kind: 'video', size: 1 }] } });
    const uploadId = start.json().uploadId;
    const session = await auth.findSession({ sessionId });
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

describe('transfer deadline renewal', () => {
  test('extends only the matching session, never shortens deadlines or recreates revoked contexts', () => {
    jest.useFakeTimers();
    const store = new TransferStore();
    const expiresAt = Date.now() + 1000;
    const input = { session: { user: { userId: 'u' } as never, expiresAt, csrfToken: 'csrf' }, sessionId: 'first', videoId: 'v', kind: 'download' as const, revision: 0 };
    try {
      const first = store.create(input);
      const second = store.create({ ...input, sessionId: 'second' });
      store.renewSession('first', expiresAt + 2000);
      store.renewSession('first', expiresAt + 1000);
      expect(store.get(first, 'first', 'v', 'download').session.expiresAt).toBe(expiresAt + 2000);
      expect(store.get(second, 'second', 'v', 'download').session.expiresAt).toBe(expiresAt);
      store.invalidate({ sessionId: 'first' }, true);
      store.invalidate({ sessionId: 'first' }, false);
      store.renewSession('first', expiresAt + 3000);
      expect(() => store.get(first, 'first', 'v', 'download')).toThrow('invalidated');
    } finally {
      store.close();
      jest.useRealTimers();
    }
  });
});
