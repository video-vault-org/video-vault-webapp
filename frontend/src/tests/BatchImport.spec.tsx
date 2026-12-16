import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { test, expect, vi } from 'vitest';
import { BatchImport } from '../components/BatchImport';
import { createVideo, DuplicateVideo } from '../lib/videoUpload';
import type { Keys } from '../lib/types';
import { config, video } from './fixtures';

vi.mock('../lib/videoUpload', async (original) => ({
  ...(await original<typeof import('../lib/videoUpload')>()),
  createVideo: vi.fn()
}));

test('shows total and per-file progress, continues after errors and retries only unfinished rows', async () => {
  const saved = vi.fn(async () => {});
  const records = ['first', 'second', 'third'].map((title) => ({
    title,
    recorded: '2024-01-01',
    persons: 'Ada',
    videoFile: title + '.mp4',
    thumbnailFile: 'image.jpg'
  }));
  const files = [
    new File([JSON.stringify(records)], 'videos.json'),
    new File(['thumb'], 'image.jpg', { type: 'image/jpeg' }),
    ...records.map((row) => new File([row.title], row.videoFile, { type: 'video/mp4' }))
  ];
  let finish!: (item: typeof video) => void;
  const pending = new Promise<typeof video>((resolve) => {
    finish = resolve;
  });
  vi.mocked(createVideo)
    .mockRejectedValueOnce(new Error('interrupted'))
    .mockImplementationOnce(async (_, input) => {
      input.onProgress({ encrypted: 1, uploaded: 0.5 });
      return pending;
    })
    .mockRejectedValueOnce(new DuplicateVideo())
    .mockResolvedValueOnce(video);
  render(<BatchImport config={config} keys={{} as Keys} videos={[]} namespace="test:" saved={saved} close={vi.fn()} />);
  const chooser = screen.getByLabelText('Ordner auswählen');
  expect(chooser).toHaveAttribute('webkitdirectory');
  fireEvent.change(chooser, { target: { files } });
  fireEvent.click(await screen.findByRole('button', { name: 'Import starten' }));
  expect(await screen.findByText('Hochladen: 50%')).toBeVisible();
  expect(screen.getByRole('progressbar', { name: /Gesamtfortschritt/ })).toHaveAttribute('value', '0.5');
  finish(video);
  expect(await screen.findByText(/third.mp4 · Duplikat übersprungen/)).toBeVisible();
  expect(saved).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Import fortsetzen' }));
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(2));
  expect(vi.mocked(createVideo).mock.calls.map(([draft]) => draft.title)).toEqual([
    'first',
    'second',
    'third',
    'first'
  ]);
});
