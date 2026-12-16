import { expect, test } from 'vitest';
import { browse, suggestions, durationLabel } from '../lib/browse';
import { formatValue } from '../lib/catalog';
import type { Bootstrap, PlainVideo } from '../lib/types';

const field = { key: 'people', name: { de: 'Personen', en: 'People' }, type: 'text' as const, multiple: true, required: false, showInDetails: true, useAsFilter: true };
const meta: Bootstrap['meta'] = { fields: [field], recorded: { withTime: false, useAsFilter: true }, sorting: [] };
const videos = [['Ada', 'Sam'], ['Sam'], ['Bob']].map((people, i) => ({
  videoId: String(i),
  plainTitle: 'Test ' + i,
  plainDescription: '',
  recorded: '2026-01-01',
  lastModified: '2026-01-0' + (i + 1),
  meta: { people, __duration: [45, 90, undefined][i] }
})) as unknown as PlainVideo[];

test('combines multiple exact values within one field and builds unique suggestions', () => {
  expect(suggestions(videos, field)).toEqual(['Ada', 'Bob', 'Sam']);
  const select = (all: boolean) => browse(videos, meta, '', {}, { people: { all, values: ['Ada', 'Sam'] } }, '+title', new Map());
  expect(select(true)).toEqual(videos.slice(0, 1));
  expect(select(false)).toEqual(videos.slice(0, 2));
});

test('keeps unknown durations last and formats dates in German and British English', () => {
  expect(browse(videos, meta, '', {}, {}, '-duration', new Map())).toEqual([videos[1], videos[0], videos[2]]);
  expect(durationLabel(3663)).toBe('1:01:03');
  expect(durationLabel(null)).toBe('');
  expect(formatValue('2025-12-24', { type: 'date' }, 'en')).toBe('24 December 2025');
  expect(formatValue('2025-12-24', { type: 'date' }, 'de')).toBe('24. Dezember 2025');
});
