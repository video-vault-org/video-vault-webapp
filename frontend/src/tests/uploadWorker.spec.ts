import { expect, test, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { createKeys } from '../lib/crypto';

test('the real worker reports the original read exception and phase without file contents or keys', async () => {
  const scope = {
    onmessage: undefined as ((event: { data: unknown }) => void) | undefined,
    postMessage: vi.fn()
  };
  vi.stubGlobal('self', scope);
  await import('../lib/upload.worker');
  const keys = await createKeys();
  const file = new File(['private-file-contents'], 'private-name.mp4');
  file.slice = () => {
    throw new DOMException('The selected file cannot be read', 'NotReadableError');
  };
  scope.onmessage!({ data: { type: 'encrypt', file, kind: 'video', identity: 'private-video.video', key: keys.encryption, partBytes: 4 * 1024 ** 2 } });
  await waitFor(() =>
    expect(scope.postMessage).toHaveBeenCalledWith({
      type: 'error',
      failure: { phase: 'file-read', name: 'NotReadableError', message: 'The selected file cannot be read' }
    })
  );
  expect(JSON.stringify(scope.postMessage.mock.calls)).not.toMatch(/private-file-contents|private-name|private-video|encryption|CryptoKey/);
});
