import { compare, filterVideos, sortVideos } from './catalog';
import type { Bootstrap, MetaField, PlainVideo } from './types';

interface Selection {
  values: string[];
  all: boolean;
}

type SelectionMap = Record<string, Selection>;

const matches = function (video: PlainVideo, field: MetaField, selection: Selection) {
  const values = [video.meta[field.key]].flat();
  const contains = (needle: string) => values.some((value) => value != null && compare(value, needle, field.type) === 0);
  return selection.all ? selection.values.every(contains) : selection.values.some(contains);
};

const suggestions = function (videos: PlainVideo[], field: MetaField) {
  const values = videos.flatMap((video) => [video.meta[field.key]].flat()).filter((value) => value !== undefined && value !== null && value !== '');
  return [
    ...new Set(
      values.map((value) => {
        if (field.type !== 'datetime') return String(value);
        const date = new Date(String(value));
        return isNaN(date.getTime()) ? '' : new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
      })
    )
  ]
    .filter(Boolean)
    .sort((a, b) => compare(a, b, field.type));
};

const browse = function (videos: PlainVideo[], meta: Bootstrap['meta'], query: string, filters: Record<string, string>, selections: SelectionMap, order: string, random: Map<string, number>) {
  const fields = meta.fields.filter((f) => f.useAsFilter && selections[f.key]?.values?.length);
  const items = filterVideos(videos, query, filters, meta).filter((v) => fields.every((f) => matches(v, f, selections[f.key])));
  if (order === 'random') return items.sort((a, b) => (random.get(a.videoId) ?? 0) - (random.get(b.videoId) ?? 0));
  const direction = order.startsWith('-') ? 'desc' : 'asc';
  const key = order.slice(1);
  if (key === 'modified') return items.sort((a, b) => Date.parse(b.lastModified) - Date.parse(a.lastModified));
  if (key === 'duration')
    return items.sort((a, b) => {
      const x = Number(a.meta.__duration) || 0,
        y = Number(b.meta.__duration) || 0;
      return !x || !y ? Number(!x) - Number(!y) : direction === 'asc' ? x - y : y - x;
    });
  if (key === 'recorded' || key === 'title') return sortVideos(items, { ...meta, sorting: [{ source: key, direction }] });
  if (key.startsWith('meta:') && meta.fields.some((f) => f.key === key.slice(5))) return sortVideos(items, { ...meta, sorting: [{ source: 'meta', key: key.slice(5), direction }] });
  return sortVideos(items, meta);
};

const durationLabel = function (seconds: unknown) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '';
  const n = Math.max(1, Math.round(seconds));
  const parts = [Math.floor(n / 60) % 60, n % 60].map((s) => String(s).padStart(2, '0'));
  if (n >= 3600) parts.unshift(String(Math.floor(n / 3600)));
  return parts.join(':');
};

export { browse, suggestions, durationLabel, type SelectionMap };
