type DownloadPhase = 'request' | 'response' | 'decryption' | 'worker' | 'validation';
type DownloadReason = 'network' | 'http' | 'range' | 'length' | 'decryption' | 'worker-unavailable' | 'worker-changed' | 'worker-timeout' | 'stream';

/** Retains the original failure locally; only explicit diagnostic fields are logged. */
class DownloadError extends Error {
  constructor(
    public readonly phase: DownloadPhase,
    public readonly reason: DownloadReason,
    cause?: unknown
  ) {
    super(`download-${reason}`, { cause });
    this.name = 'DownloadError';
  }
}

/** Never include exception messages, stacks, URLs, arbitrary properties or media/account data. */
const downloadDiagnostic = function (error: unknown, phase: DownloadPhase, reason: DownloadReason, receivedBytes: number, expectedBytes: number) {
  const original = error instanceof DownloadError ? error.cause : error;
  const name = original instanceof Error || original instanceof DOMException ? original.name : 'UnknownError';
  const allowedNames = ['Error', 'TypeError', 'RangeError', 'AbortError', 'NetworkError', 'OperationError', 'DataError', 'InvalidAccessError', 'InvalidStateError', 'NotSupportedError', 'SecurityError', 'TimeoutError', 'DataCloneError'];
  const status = typeof original === 'object' && original !== null && 'status' in original ? original.status : undefined;
  const httpStatus = typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599 ? status : undefined;
  return {
    phase: error instanceof DownloadError ? error.phase : phase,
    reason: httpStatus !== undefined ? 'http' : error instanceof DownloadError ? error.reason : reason,
    errorName: allowedNames.includes(name) ? name : 'UnknownError',
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    receivedBytes,
    expectedBytes
  };
};

export { DownloadError, downloadDiagnostic, type DownloadPhase, type DownloadReason };
