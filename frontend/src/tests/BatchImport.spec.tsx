import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { test, expect, vi } from 'vitest';
import { BatchImport } from '../components/BatchImport';
import { createVideo, DuplicateVideo } from '../lib/videoUpload';
import { readFolder } from '../lib/folderImport';
import { LanguageProvider } from '../lib/ui';
import type { Keys, MetaField } from '../lib/types';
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
    meta: { people: ['Ada'] },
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

test.each(['de', 'en'])('generates an importable example for configured fields and choices in %s', async (language) => {
  localStorage.setItem('videovault.language', language);
  const base = config.meta.fields[0];
  const fields: MetaField[] = [
    { ...base, key: 'places' },
    { ...base, key: 'rating', type: 'number', multiple: false },
    { ...base, key: 'featured', type: 'boolean', multiple: false },
    { ...base, key: 'dates', type: 'date' },
    { ...base, key: 'start', type: 'datetime', multiple: false },
    { ...base, key: 'season', options: ['Winter', 'Summer'], multiple: false },
    { ...base, key: 'sports', options: ['Ski', 'Swimming', 'Hiking'] }
  ];
  const settings = { ...config, meta: { ...config.meta, recorded: { ...config.meta.recorded, withTime: true }, fields } };
  const { container } = render(
    <LanguageProvider>
      <BatchImport config={settings} keys={{} as Keys} videos={[]} namespace="test:" saved={vi.fn()} close={vi.fn()} />
    </LanguageProvider>
  );
  const manifest = container.querySelector('pre')!.textContent!;
  const [row] = JSON.parse(manifest);
  const text = language === 'de' ? 'Beispiel' : 'Example';
  expect(row.title).toBe(language === 'de' ? 'Urlaub' : 'Holiday');
  expect(row.recorded).toBe('2026-01-02T14:30:00Z');
  expect(row.meta).toEqual({
    places: [text + ' 1', text + ' 2'],
    rating: 1,
    featured: true,
    dates: ['2026-01-02', '2026-01-03'],
    start: '2026-01-02T14:30:00Z',
    season: 'Winter',
    sports: ['Ski', 'Swimming']
  });
  const [entry] = await readFolder([
    new File([manifest], 'videos.json'),
    new File(['video'], row.videoFile, { type: 'video/mp4' }),
    new File(['thumb'], row.thumbnailFile, { type: 'image/webp' })
  ], fields);
  expect(entry.draft?.meta).toEqual({ ...row.meta, start: '2026-01-02T14:30:00.000Z' });
});

test('shows an empty meta object and a date without time when no fields are configured', () => {
  const settings = { ...config, meta: { ...config.meta, fields: [] } };
  const { container } = render(
    <BatchImport config={settings} keys={{} as Keys} videos={[]} namespace="test:" saved={vi.fn()} close={vi.fn()} />
  );
  const [row] = JSON.parse(container.querySelector('pre')!.textContent!);
  expect(row.meta).toEqual({});
  expect(row.recorded).toBe('2026-01-02');
});
