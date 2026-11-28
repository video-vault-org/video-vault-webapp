type UploadPhase = 'start' | 'file-read' | 'encryption' | 'worker' | 'packet-request' | 'packet-response' | 'packet-acknowledgement' | 'complete';

interface WorkerFailure {
  phase: UploadPhase;
  name: string;
  message: string;
}

interface UploadContext {
  phase: UploadPhase;
  kind?: 'video' | 'thumbnail';
  packetOffset?: number;
  responseStatus?: number;
  attempt?: number;
  retryInMs?: number;
}

/** Retains the original exception locally, without putting its potentially sensitive message into logs. */
class UploadError extends Error {
  constructor(
    public readonly phase: UploadPhase,
    cause: unknown
  ) {
    super(phase === 'packet-acknowledgement' ? 'upload-protocol' : `upload-${phase}`, { cause });
    this.name = 'UploadError';
  }
}

/** Explicit fields only: never serialize a File, CryptoKey, worker event, response body or arbitrary error properties. */
const serializeWorkerFailure = function (error: unknown): WorkerFailure {
  const original = error instanceof UploadError ? error.cause : error;
  return {
    phase: error instanceof UploadError ? error.phase : 'encryption',
    name: original instanceof Error || original instanceof DOMException ? original.name : 'UnknownError',
    message: original instanceof Error || original instanceof DOMException ? original.message : 'Unknown worker error'
  };
};

const restoreWorkerFailure = function (failure: WorkerFailure): UploadError {
  const cause = new Error(failure.message);
  cause.name = failure.name;
  return new UploadError(failure.phase, cause);
};

/** Only standard error names and fixed phase/counter fields may reach the browser console. */
const uploadDiagnostic = function (error: unknown, context: UploadContext) {
  const original = error instanceof UploadError ? error.cause : error;
  const name = original instanceof Error || original instanceof DOMException ? original.name : 'UnknownError';
  const allowedNames = [
    'Error',
    'TypeError',
    'SyntaxError',
    'RangeError',
    'NotReadableError',
    'NotFoundError',
    'SecurityError',
    'AbortError',
    'NetworkError',
    'OperationError',
    'DataError',
    'InvalidAccessError',
    'InvalidStateError',
    'NotSupportedError',
    'DataCloneError',
    'QuotaExceededError'
  ];
  return { ...context, phase: error instanceof UploadError ? error.phase : context.phase, errorName: allowedNames.includes(name) ? name : 'UnknownError' };
};

export { UploadError, serializeWorkerFailure, restoreWorkerFailure, uploadDiagnostic, type UploadPhase, type WorkerFailure, type UploadContext };
