import { DatabaseAdapter } from '@/db/adapters/DatabaseAdapter';

interface TransferScope {
  userId?: string;
  sessionId?: string;
  videoId?: string;
}

type TransferListener = (scope: TransferScope, starting: boolean) => void;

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

/** Invalidates before mutation and after settlement, including failed/partial changes and in-flight initializations. */
const withTransferChange = async function <T>(db: DatabaseAdapter, scope: TransferScope, action: () => Promise<T>): Promise<T> {
  for (const listener of listeners.get(db) ?? []) listener(scope, true);
  try {
    return await action();
  } finally {
    for (const listener of listeners.get(db) ?? []) listener(scope, false);
  }
};

export { TransferScope, TransferListener, watchTransfers, withTransferChange };
