import { DatabaseAdapter } from '@/db/adapters/DatabaseAdapter';

interface TransferScope {
  userId?: string;
  sessionId?: string;
  videoId?: string;
}

type SessionRenewalListener = (sessionId: string, expiresAt: number) => void;

type TransferListener = (scope: TransferScope, starting: boolean) => void;

const renewalListeners = new WeakMap<DatabaseAdapter, Set<SessionRenewalListener>>();

const listeners = new WeakMap<DatabaseAdapter, Set<TransferListener>>();

/** Shares invalidations between services using the same database in this process. */
const watchTransfers = function (db: DatabaseAdapter, listener: TransferListener): () => void {
  let callbacks = listeners.get(db);
  if (!callbacks) listeners.set(db, (callbacks = new Set()));
  callbacks.add(listener);
  return function () {
    callbacks.delete(listener);
  };
};

/** Propagates persisted sliding expiry to this process's existing transfer contexts. */
const watchSessionRenewals = function (db: DatabaseAdapter, listener: SessionRenewalListener): () => void {
  let callbacks = renewalListeners.get(db);
  if (!callbacks) renewalListeners.set(db, (callbacks = new Set()));
  callbacks.add(listener);
  return function () {
    callbacks.delete(listener);
  };
};

const sessionRenewed = function (db: DatabaseAdapter, sessionId: string, expiresAt: number): void {
  for (const listener of renewalListeners.get(db) ?? []) listener(sessionId, expiresAt);
};

/** Invalidates before mutation and after settlement, including failed/partial changes and in-flight initializations. */
const withTransferChange = async function <T>(db: DatabaseAdapter, scope: TransferScope, action: () => Promise<T>): Promise<T> {
  for (const listener of listeners.get(db) ?? []) listener(scope, true);
  try {
    return await action();
  } finally {
    for (const listener of listeners.get(db) ?? []) listener(scope, false);
  }
};

export { TransferScope, TransferListener, SessionRenewalListener, watchTransfers, withTransferChange, watchSessionRenewals, sessionRenewed };
