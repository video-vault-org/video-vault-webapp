import { ApiError, request } from './api';
import type { UploadSession } from './uploadResume';
import { encryptedFileSize, unbase64 } from './crypto';
import { UploadError, restoreWorkerFailure, uploadDiagnostic } from './uploadErrors';
import type { WorkerFailure, UploadContext } from './uploadErrors';

interface UploadFile {
  kind: 'video' | 'thumbnail';
  file: File;
}

interface UploadProgress {
  resumedBytes?: number;
  encrypted: number;
  uploaded: number;
}

interface WorkerMessage {
  type: 'packet' | 'progress' | 'done' | 'error';
  offset?: number;
  data?: ArrayBuffer;
  bytes?: number;
  failure?: WorkerFailure;
}

/** Retries the same encrypted bytes, never re-encrypting a failed packet. */
const retryUploadRequest = async function <T>(action: () => Promise<T>, signal: AbortSignal, retrying?: (error: unknown, attempt: number, retryInMs: number) => void): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await action();
    } catch (error) {
      const retryable =
        error instanceof TypeError || error instanceof SyntaxError || (error instanceof DOMException && ['NetworkError', 'AbortError'].includes(error.name)) || (error instanceof ApiError && (error.status >= 500 || error.status === 409));
      if (signal.aborted || !retryable || attempt >= 2) throw error;
      retrying?.(error, attempt + 1, 300 * (attempt + 1));
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        };
        const timer = setTimeout(
          () => {
            signal.removeEventListener('abort', abort);
            resolve();
          },
          300 * (attempt + 1)
        );
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      });
    }
  }
};

/** Encrypts in a worker with one packet in flight and at most one packet being prepared ahead. */
const uploadFiles = async function ({
  videoId,
  files,
  key,
  signal,
  onProgress,
  resume
}: {
  resume?: UploadSession;
  videoId: string;
  files: UploadFile[];
  key: CryptoKey;
  signal: AbortSignal;
  onProgress: (progress: UploadProgress) => void;
}): Promise<void> {
  const context: UploadContext = { phase: 'start' };
  try {
    const sizes = files.map(({ kind, file }) => ({ kind, size: encryptedFileSize(file.size) }));
    const total = sizes.reduce((sum, file) => sum + file.size, 0);
    const base = `/api/video/upload/${videoId}`;
    onProgress({ encrypted: 0, uploaded: 0 });
    const start = async function () {
      const response = await request(`${base}/start`, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: sizes })
      });
      return (await response.json()) as { uploadId: string; maxPartBytes: number };
    };

    const { uploadId, maxPartBytes } = resume ?? (await start());
    let uploaded = 0,
      encrypted = 0,
      previousFiles = 0;
    const resumedBytes = resume ? resume.offsets.video + resume.offsets.thumbnail : 0;
    const report = () => onProgress({ encrypted: encrypted / total, uploaded: uploaded / total, ...(resumedBytes ? { resumedBytes } : {}) });
    const retrying = function (error: unknown, attempt: number, retryInMs: number) {
      const responseStatus = error instanceof ApiError ? error.status : context.responseStatus;
      console.warn('Video upload retry', uploadDiagnostic(error, { ...context, responseStatus, attempt, retryInMs }));
    };

    const session = `${base}/${uploadId}`;
    try {
      for (const { kind, file } of files) {
        const offset = resume?.offsets[kind] ?? 0;
        const size = encryptedFileSize(file.size);
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > size) throw new Error('Invalid upload offset');
        if (offset > 0) {
          encrypted = uploaded = previousFiles + offset;
          report();
          if (offset === size) {
            previousFiles += size;
            continue;
          }
        }
        context.kind = kind;
        context.phase = 'worker';
        delete context.packetOffset;
        delete context.responseStatus;
        const worker = new Worker(new URL('./upload.worker.ts', import.meta.url), { type: 'module' });
        const packetController = new AbortController();
        try {
          await new Promise<void>((resolve, reject) => {
            let settled = false;
            const abort = () => finish(new DOMException('Upload aborted', 'AbortError'));
            const finish = (error?: unknown) => {
              if (settled) return;
              settled = true;
              signal.removeEventListener('abort', abort);
              // Stop an in-flight PUT before cleanup when reading/encryption has failed ahead of it.
              if (error) packetController.abort();
              if (error) reject(error);
              else resolve();
            };

            signal.addEventListener('abort', abort, { once: true });
            worker.onerror = (event) => {
              event.preventDefault?.();
              finish(new UploadError('worker', event.error ?? new Error(event.message || 'Worker failed')));
            };

            worker.onmessageerror = () => finish(new UploadError('worker', new Error('Worker message could not be decoded')));

            worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
              if (settled) return;
              const message = event.data;
              if (message.type === 'progress') {
                encrypted = Math.max(encrypted, previousFiles + message.bytes!);
                report();
              } else if (message.type === 'done') finish();
              else if (message.type === 'error') {
                finish(message.failure ? restoreWorkerFailure(message.failure) : new UploadError('worker', new Error('Worker failed without details')));
              } else if (message.type === 'packet') {
                const { data, offset } = message as { data: ArrayBuffer; offset: number };
                context.packetOffset = offset;
                void retryUploadRequest(
                  async () => {
                    context.phase = 'packet-request';
                    delete context.responseStatus;
                    const response = await request(`${session}/${kind}?offset=${offset}`, {
                      method: 'PUT',
                      signal: packetController.signal,
                      headers: { 'Content-Type': 'application/octet-stream', 'X-Video-Transfer': uploadId },
                      body: data
                    });
                    context.responseStatus = response.status;
                    context.phase = 'packet-response';
                    // Reading a 200 response can still fail or end with truncated JSON. Retry the same ciphertext.
                    const acknowledgement: unknown = await response.json();
                    context.phase = 'packet-acknowledgement';
                    if (typeof acknowledgement !== 'object' || acknowledgement === null || !('received' in acknowledgement) || acknowledgement.received !== offset + data.byteLength) {
                      throw new UploadError('packet-acknowledgement', new Error('Invalid upload acknowledgement'));
                    }
                    return acknowledgement.received as number;
                  },
                  packetController.signal,
                  retrying
                )
                  .then((received) => {
                    if (settled) return;
                    uploaded = previousFiles + received;
                    report();
                    context.phase = 'worker';
                    worker.postMessage({ type: 'ack', offset: received });
                  })
                  .catch((error: unknown) => {
                    if (settled) return;
                    finish(context.phase === 'packet-response' ? new UploadError('packet-response', error) : error);
                  });
              }
            };
            if (signal.aborted) {
              abort();
              return;
            }
            try {
              worker.postMessage({
                type: 'encrypt',
                file,
                kind,
                identity: `${videoId}.${kind}`,
                key,
                partBytes: maxPartBytes,
                resume: resume ? { offset, wrapped: unbase64(resume.wrapped[kind]!) } : undefined
              });
            } catch (error) {
              finish(new UploadError('worker', error));
            }
          });
        } finally {
          packetController.abort();
          worker.terminate();
        }
        previousFiles += encryptedFileSize(file.size);
      }
      context.phase = 'complete';
      delete context.kind;
      delete context.packetOffset;
      delete context.responseStatus;
      await retryUploadRequest(() => request(`${session}/complete`, { method: 'POST', signal, headers: { 'X-Video-Transfer': uploadId } }), signal, retrying);
    } finally {
      if (!resume) {
        // Removes partial data after failure, or only session metadata after successful completion.
        const cleanup = new AbortController();
        const timeout = setTimeout(() => cleanup.abort(), 5000);
        try {
          await request(session, { method: 'DELETE', signal: cleanup.signal, headers: { 'X-Video-Transfer': uploadId } }).catch(() => undefined);
        } finally {
          clearTimeout(timeout);
        }
      }
    }
  } catch (error) {
    if (!signal.aborted) {
      const responseStatus = error instanceof ApiError ? error.status : context.responseStatus;
      console.error('Video upload failed', uploadDiagnostic(error, { ...context, responseStatus }));
    }
    throw error;
  }
};

export { uploadFiles, type UploadProgress, type UploadFile };
