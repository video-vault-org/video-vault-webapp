import { render, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { Thumbnail } from '../components/Thumbnail';
import { request } from '../lib/api';
import type { Keys } from '../lib/types';
import { video } from './fixtures';

vi.mock('../lib/api', () => ({ request: vi.fn() }));

test('caps thumbnail work across cards, releases slots after errors and discards unmounted requests', async () => {
  const fail: (() => void)[] = [];
  const signals: AbortSignal[] = [];
  vi.mocked(request).mockImplementation(
    (_path, init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init!.signal!;
        signals.push(signal);
        fail.push(() => reject(new Error('thumbnail')));
        signal.addEventListener('abort', () => reject(signal.reason));
      })
  );

  const { unmount } = render(
    <>
      {Array.from({ length: 8 }, (_, i) => (
        <Thumbnail key={i} video={{ ...video, videoId: String(i) }} keys={{} as Keys} namespace="grid:" />
      ))}
    </>
  );
  await waitFor(() => expect(request).toHaveBeenCalledTimes(4));
  fail[0]();
  await waitFor(() => expect(request).toHaveBeenCalledTimes(5));
  unmount();
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  await Promise.resolve();
  expect(request).toHaveBeenCalledTimes(5);
});
