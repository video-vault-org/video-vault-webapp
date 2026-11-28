import { expect, test } from 'vitest';
import { UploadError, serializeWorkerFailure, restoreWorkerFailure, uploadDiagnostic } from '../lib/uploadErrors';
import { errorText } from '../lib/ui';

test('preserves the worker exception name and message across the message boundary without arbitrary properties', () => {
  const original = Object.assign(new DOMException('Cannot read private.mp4', 'NotReadableError'), { fileContents: 'secret', key: 'secret' });
  const failure = serializeWorkerFailure(new UploadError('file-read', original));
  expect(failure).toEqual({ phase: 'file-read', name: 'NotReadableError', message: 'Cannot read private.mp4' });
  const restored = restoreWorkerFailure(structuredClone(failure));
  expect(restored.phase).toBe('file-read');
  expect(restored.cause).toMatchObject({ name: 'NotReadableError', message: 'Cannot read private.mp4' });
  expect(uploadDiagnostic(restored, { phase: 'worker', kind: 'video', packetOffset: 42 })).toEqual({ phase: 'file-read', kind: 'video', packetOffset: 42, errorName: 'NotReadableError' });
});

test('does not copy arbitrary error names, properties, messages or payloads into diagnostics', () => {
  const original = Object.assign(new Error('secret-key private.mp4'), { name: 'secret-name', key: 'secret-key', file: 'private.mp4' });
  expect(uploadDiagnostic(new UploadError('encryption', original), { phase: 'worker' })).toEqual({ phase: 'encryption', errorName: 'UnknownError' });
  expect(serializeWorkerFailure({ file: 'private.mp4', key: 'secret' })).toEqual({ phase: 'encryption', name: 'UnknownError', message: 'Unknown worker error' });
});

test.each(['de', 'en'])('provides distinct, safe read/encryption/acknowledgement errors in %s', (language) => {
  const t = function (de: string, en: string) {
    return language === 'de' ? de : en;
  };
  const cause = new Error('private.mp4 secret-key');
  const messages = ['file-read', 'encryption', 'packet-response', 'packet-acknowledgement'].map((phase) => errorText(new UploadError(phase as 'file-read' | 'encryption' | 'packet-response' | 'packet-acknowledgement', cause), t));
  expect(messages[0]).toMatch(language === 'de' ? /lokal/ : /stored on this device/);
  expect(messages[1]).toMatch(language === 'de' ? /verschlüsselt/ : /encrypted/);
  expect(messages[2]).toMatch(language === 'de' ? /Bestätigung/ : /acknowledgement/);
  expect(messages[3]).toBe(messages[2]);
  expect(messages.join(' ')).not.toMatch(/private\.mp4|secret-key/);
});
