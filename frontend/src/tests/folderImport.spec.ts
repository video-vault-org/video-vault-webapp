import { expect, test } from 'vitest';
import { readFolder } from '../lib/folderImport';
import { config } from './fixtures';

const movie = new File(['video'], 'movie.mp4', { type: 'video/mp4' });
const image = new File(['thumb'], 'thumb.jpg', { type: 'image/jpeg' });
const row = {
  titel: 'Holiday',
  description: '',
  recorded: '2024-02-29',
  persons: 'Ada\nBob',
  videoFile: 'sub/movie.mp4',
  thumbnailFile: 'thumb.jpg'
};

const folder = function (data: unknown) {
  Object.defineProperty(movie, 'webkitRelativePath', { value: 'folder/sub/movie.mp4', configurable: true });
  return [movie, image, new File([JSON.stringify(data)], 'videos.json')];
};

test('maps localized legacy manifest fields, nested files and explicit metadata', async () => {
  const fields = [
    ...config.meta.fields,
    { ...config.meta.fields[0], key: 'yr', name: { de: 'Jahr', en: 'Year' }, type: 'number' as const, multiple: false },
    { ...config.meta.fields[0], key: 'tags', name: { de: 'Stichworte', en: 'Tags' } }
  ];
  const rows = await readFolder(folder([{ ...row, year: 2024, tags: 'A\nB' }]), fields);
  expect(rows[0].draft).toEqual({
    title: 'Holiday',
    description: '',
    recorded: '2024-02-29T00:00:00.000Z',
    meta: { people: ['Ada', 'Bob'], yr: 2024, tags: ['A', 'B'] },
    video: movie,
    thumbnail: image
  });
  const { persons, titel, ...entry } = row;
  const [modern] = await readFolder(
    folder([{ ...entry, title: titel, meta: { people: [persons] } }]),
    config.meta.fields
  );
  expect(modern.draft?.meta).toEqual({ people: [persons] });
});

test('reports invalid entries without blocking subsequent videos or accessing remote files', async () => {
  const results = await readFolder(
    folder([
      null,
      { ...row, videoFile: 'https://example.com/movie.mp4' },
      { ...row, recorded: '2023-02-29' },
      { ...row, persons: '' },
      row
    ]),
    config.meta.fields
  );
  expect(results.map((entry) => entry.error)).toEqual(['media', 'media', 'invalid', 'fields', undefined]);
  await expect(readFolder([], [])).rejects.toThrow('manifest');
  await expect(readFolder(folder({}), [])).rejects.toThrow('manifest');
});
