import { expect, test } from 'vitest';
import { DownloadError, downloadDiagnostic } from '../lib/downloadErrors';

test('unknown error names and arbitrary error properties cannot enter download diagnostics', () => {
  const error = Object.assign(new Error('private-password'), { name: 'private-user-key', stack: 'private-stack', url: 'https://secret.invalid', status: 'private-status', data: 'private-content' });
  const result = downloadDiagnostic(new DownloadError('response', 'network', error), 'worker', 'stream', 12, 100);
  expect(result).toEqual({ phase: 'response', reason: 'network', errorName: 'UnknownError', receivedBytes: 12, expectedBytes: 100 });
  expect(JSON.stringify(result)).not.toMatch(/private|secret/);
});

test.each([-1, 0, 399, 600, 503.5, Infinity, '503'])('does not log an invalid HTTP error status %j', (status) => {
  const result = downloadDiagnostic(Object.assign(new Error('private'), { status }), 'request', 'network', 0, 100);
  expect(result).not.toHaveProperty('httpStatus');
  expect(result.reason).toBe('network');
});
