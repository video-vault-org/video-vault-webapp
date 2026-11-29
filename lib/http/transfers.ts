import { createHash, randomUUID } from 'node:crypto';
import { AuthenticatedSession } from '@/service/AuthService';
import { TransferScope } from '@/service/transferInvalidation';
import { HttpError } from './errors';

interface TransferContext {
  session: AuthenticatedSession;
  credentialHash: string;
  videoId: string;
  kind: 'download' | 'upload';
  size?: number;
}

/** Process-local, session-bound authorizations. Packets never renew expiry; regular requests propagate renewed session deadlines. Mutations invalidate pending starts too. */
class TransferStore {
  public revision = 0;
  private changing = 0;
  private readonly entries = new Map<string, TransferContext>();
  private readonly timer: ReturnType<typeof setInterval>;

  public constructor() {
    this.timer = setInterval(() => this.prune(), 60_000);
    this.timer.unref();
  }

  public create({ session, sessionId, videoId, kind, size, revision, id = randomUUID() }: { session: AuthenticatedSession; sessionId: string; videoId: string; kind: TransferContext['kind']; size?: number; revision: number; id?: string }): string {
    if (revision !== this.revision || this.changing) throw new HttpError(409, 'Transfer authorization changed; start again');
    if (session.expiresAt <= Date.now()) throw new HttpError(401, 'Session expired');
    this.prune();
    if (this.entries.size >= 10_000) throw new HttpError(503, 'Too many active transfers');
    this.entries.set(id, { session: { ...session, user: { ...session.user } }, credentialHash: this.digest(sessionId), videoId, kind, size });
    return id;
  }

  public get(id: string, sessionId: string, videoId: string, kind: TransferContext['kind']): TransferContext {
    if (!sessionId) throw new HttpError(401, 'Authentication required');
    const context = this.entries.get(id);
    if (!context) throw new HttpError(409, 'Transfer expired or invalidated; start again');
    if (context.credentialHash !== this.digest(sessionId) || context.videoId !== videoId || context.kind !== kind) throw new HttpError(403, 'Transfer scope mismatch');
    if (context.session.expiresAt <= Date.now()) {
      this.entries.delete(id);
      throw new HttpError(401, 'Session expired');
    }
    return context;
  }

  public renewSession(sessionId: string, expiresAt: number): void {
    const hash = this.digest(sessionId);
    for (const context of this.entries.values()) {
      if (context.credentialHash === hash) context.session.expiresAt = Math.max(context.session.expiresAt, expiresAt);
    }
  }

  public delete(id: string): void {
    this.entries.delete(id);
  }

  public invalidate(scope: TransferScope, starting: boolean): void {
    this.revision++;
    this.changing += starting ? 1 : -1;
    for (const [id, entry] of this.entries) {
      if ((scope.userId && entry.session.user.userId === scope.userId) || (scope.sessionId && entry.credentialHash === this.digest(scope.sessionId)) || (scope.videoId && entry.videoId === scope.videoId)) this.entries.delete(id);
    }
  }

  public close(): void {
    clearInterval(this.timer);
    this.entries.clear();
  }

  private prune(): void {
    for (const [id, context] of this.entries) if (context.session.expiresAt <= Date.now()) this.entries.delete(id);
  }

  private digest(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }
}

export { TransferStore, TransferContext };
