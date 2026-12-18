import { expect, test } from 'vitest';
import { readFolder } from '../lib/folderImport';
import { config } from './fixtures';

const movie = new File(['video'], 'movie.mp4', { type: 'video/mp4' });
const image = new File(['thumb'], 'thumb.jpg', { type: 'image/jpeg' });
const row = {
  title: 'Holiday',
  description: '',
  recorded: '2024-02-29',
  meta: { people: ['Ada', 'Bob'] },
  videoFile: 'sub/movie.mp4',
  thumbnailFile: 'thumb.jpg'
};

const folder = function (data: unknown) {
  Object.defineProperty(movie, 'webkitRelativePath', { value: 'folder/sub/movie.mp4', configurable: true });
  return [movie, image, new File([JSON.stringify(data)], 'videos.json')];
};

test('imports nested files and metadata using only configured keys', async () => {
  const fields = [
    ...config.meta.fields,
    { ...config.meta.fields[0], key: 'yr', name: { de: 'Jahr', en: 'Year' }, type: 'number' as const, multiple: false },
    { ...config.meta.fields[0], key: 'tags', name: { de: 'Stichworte', en: 'Tags' } }
  ];
  const rows = await readFolder(folder([{ ...row, meta: { ...row.meta, yr: 2024, tags: ['A', 'B'] } }]), fields);
  expect(rows[0].draft).toEqual({
    title: 'Holiday',
    description: '',
    recorded: '2024-02-29T00:00:00.000Z',
    meta: { people: ['Ada', 'Bob'], yr: 2024, tags: ['A', 'B'] },
    video: movie,
    thumbnail: image
  });
});

test('rejects aliases, misplaced fields, unknown keys and invalid array values', async () => {
  const invalid = [
    { ...row, title: undefined, titel: row.title },
    { ...row, titel: 'Other' },
    { ...row, persons: 'Ada' },
    { ...row, tags: ['A'] },
    { ...row, year: 2024 },
    { ...row, people: ['Ada'] },
    { ...row, meta: { ...row.meta, Personen: ['Ada'] } },
    { ...row, meta: { people: 'Ada\nBob' } },
    { ...row, meta: { people: [1] } },
    { ...row, meta: {} },
    { ...row, meta: null }
  ];
  const results = await readFolder(folder(invalid), config.meta.fields);
  expect(results[0].error).toBe('invalid');
  expect(results.slice(1).every((entry) => entry.error === 'fields')).toBe(true);
});

test('requires arrays even for optional multi-value fields and accepts omitted metadata without required fields', async () => {
  const fields = [{ ...config.meta.fields[0], required: false }];
  const results = await readFolder(folder([
    { ...row, meta: { people: '' } },
    { ...row, meta: { people: ['Ada'] } },
    { ...row, meta: undefined }
  ]), fields);
  expect(results[0].error).toBe('fields');
  expect(results[1].draft?.meta).toEqual({ people: ['Ada'] });
  expect(results[2].draft?.meta).toEqual({});
});

test('reports invalid entries without blocking subsequent videos or accessing remote files', async () => {
  const results = await readFolder(
    folder([
      null,
      { ...row, videoFile: 'https://example.com/movie.mp4' },
      { ...row, recorded: '2023-02-29' },
      { ...row, meta: { people: [] } },
      row
    ]),
    config.meta.fields
  );
  expect(results.map((entry) => entry.error)).toEqual(['media', 'media', 'invalid', 'fields', undefined]);
  await expect(readFolder([], [])).rejects.toThrow('manifest');
  await expect(readFolder(folder({}), [])).rejects.toThrow('manifest');
});
