import { AuthService } from '@/service/AuthService';
import { UserService } from '@/service/UserService';
import { DatabaseAdapter } from '@/db/adapters/DatabaseAdapter';

/** Shared persistence contract, executed against each real adapter. */
const sessionContract = function (database: () => DatabaseAdapter): void {
  test('stores credential digests, finds and deletes one session without affecting another', async () => {
    const db = database();
    const first = { sessionId: 'a'.repeat(64), userId: 'session-user', version: '', expiresAt: Date.now() + 3600_000 };
    const second = { ...first, sessionId: 'b'.repeat(64) };
    expect(await db.findSessionById({ sessionId: first.sessionId })).toBeNull();
    await db.createSession(first);
    await db.createSession(second);
    expect(await db.findSessionById({ sessionId: first.sessionId })).toEqual(first);
    await db.deleteSessionById({ sessionId: first.sessionId });
    await db.deleteSessionById({ sessionId: first.sessionId });
    expect(await db.findSessionById({ sessionId: first.sessionId })).toBeNull();
    expect(await db.findSessionById({ sessionId: second.sessionId })).toEqual(second);
  });

  test('atomically renews active sessions without shortening concurrent deadlines', async () => {
    const db = database();
    const now = Date.now();
    const session = { sessionId: 'renewal-session', userId: 'session-user', version: 'original', expiresAt: now + 10_000 };
    await db.createSession(session);
    expect(await db.renewSessionById({ sessionId: session.sessionId, now, expiresAt: now + 20_000 })).toBe(now + 20_000);
    await Promise.all([30_000, 40_000, 25_000].map((ttl) => db.renewSessionById({ sessionId: session.sessionId, now, expiresAt: now + ttl })));
    expect(await db.findSessionById({ sessionId: session.sessionId })).toEqual({ ...session, expiresAt: now + 40_000 });
  });

  test('session renewal never recreates missing, deleted or expired sessions', async () => {
    const db = database();
    const now = Date.now();
    const input = { sessionId: 'expired-renewal', now, expiresAt: now + 60_000 };
    expect(await db.renewSessionById(input)).toBeNull();
    await db.createSession({ sessionId: input.sessionId, userId: 'session-user', version: '', expiresAt: now });
    expect(await db.renewSessionById(input)).toBeNull();
    expect((await db.findSessionById(input))?.expiresAt).toBe(now);
    await db.deleteSessionById(input);
    expect(await db.renewSessionById(input)).toBeNull();
    expect(await db.findSessionById(input)).toBeNull();
  });

  test('credential changes invalidate existing sessions through the real adapter', async () => {
    const db = database();
    const users = new UserService(db);
    const userId = 'credential-user';
    await users.createUser({ userId, username: 'credential-user', displayName: 'Credentials', loginHash: 'old-proof', passwordKeySalt: 'salt', userKey: 'wrapped', admin: false, editor: false, moderator: false });
    const auth = new AuthService(db);
    await auth.initialize();
    const first = (await auth.login({ username: 'credential-user', loginHash: 'old-proof' }))!;
    const second = (await auth.login({ username: 'credential-user', loginHash: 'old-proof' }))!;
    await users.changeUsersPassword({ userId, loginHash: 'new-proof', passwordKeySalt: 'new', userKey: 'new' });
    expect(await auth.authenticate({ sessionId: first })).toBeNull();
    expect(await auth.authenticate({ sessionId: second })).toBeNull();
    const third = (await auth.login({ username: 'credential-user', loginHash: 'new-proof' }))!;
    expect(await auth.authenticate({ sessionId: third })).toMatchObject({ userId });
    await users.changeUsersUsername({ userId, username: 'renamed-user', loginHash: 'renamed-proof' });
    expect(await auth.authenticate({ sessionId: third })).toBeNull();
    expect(await auth.authenticate({ sessionId: (await auth.login({ username: 'renamed-user', loginHash: 'renamed-proof' }))! })).toMatchObject({ userId });
  }, 30_000);

  test('atomically replaces persistent per-user revocation versions without affecting other users', async () => {
    const db = database();
    expect(await db.findSessionVersionByUserId({ userId: 'session-user' })).toBe('');
    await db.changeSessionVersionByUserId({ userId: 'session-user', version: 'first' });
    await db.changeSessionVersionByUserId({ userId: 'other-session-user', version: 'other' });
    await db.changeSessionVersionByUserId({ userId: 'session-user', version: 'second' });
    expect(await db.findSessionVersionByUserId({ userId: 'session-user' })).toBe('second');
    expect(await db.findSessionVersionByUserId({ userId: 'other-session-user' })).toBe('other');
  });
};

export { sessionContract };
