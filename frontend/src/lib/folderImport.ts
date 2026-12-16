import { validateMetadata } from '../components/MetadataFields';
import type { MetaField } from './types';
import type { Draft } from './videoUpload';

type ImportRow = { name: string; draft?: Draft; error?: 'media' | 'fields' | 'invalid' };

const aliases: Record<string, string[]> = {
  persons: ['persons', 'person', 'people', 'personen'],
  year: ['year', 'jahr'],
  tags: ['tags', 'tag', 'schlagworte', 'schlagwörter', 'keywords']
};

const metadataOf = function (row: Record<string, unknown>, fields: MetaField[]) {
  const values: Record<string, unknown> = {};
  if (row.meta !== undefined) {
    if (!row.meta || typeof row.meta !== 'object' || Array.isArray(row.meta)) throw new Error('fields');
    for (const [key, value] of Object.entries(row.meta)) {
      if (!fields.some((field) => field.key === key)) throw new Error('fields');
      values[key] = value;
    }
  }
  for (const [key, names] of Object.entries(aliases)) {
    if (!(key in row)) continue;
    const matches = fields.filter((field) =>
      [field.key, field.name.de, field.name.en].some((name) => names.includes(name.trim().toLowerCase()))
    );
    if (matches.length !== 1 || Object.hasOwn(values, matches[0].key)) throw new Error('fields');
    const field = matches[0];
    const raw = row[key];
    values[field.key] =
      field.multiple && typeof raw === 'string'
        ? raw
            .split(/\r?\n/)
            .map((text) => text.trim())
            .filter(Boolean)
        : raw;
  }
  return validateMetadata(fields, values);
};

/** Paths are looked up only in the explicitly selected folder. Never fetch manifest URLs. */
const readFolder = async function (selected: File[], fields: MetaField[]): Promise<ImportRow[]> {
  const files = new Map(
    selected.map((file) => [file.webkitRelativePath?.split('/').slice(1).join('/') || file.name, file])
  );
  const manifest = files.get('videos.json');
  if (!manifest || manifest.size > 16 * 1024 ** 2) throw new Error('manifest');
  const records = JSON.parse((await manifest.text()).replace(/^\ufeff/, ''));
  if (!Array.isArray(records) || !records.length) throw new Error('manifest');
  return records.map((row, index) => {
    const name = typeof row?.videoFile === 'string' ? row.videoFile : '#' + (index + 1);
    const video = files.get(row?.videoFile);
    const thumbnail = files.get(row?.thumbnailFile);
    if (
      !video?.size ||
      !thumbnail?.size ||
      video === thumbnail ||
      !video.type.startsWith('video/') ||
      !/^image\/(jpeg|png|webp)$/.test(thumbnail.type)
    )
      return { name, error: 'media' };
    const title = row.titel ?? row.title;
    const description = row.description ?? '';
    if (
      typeof title !== 'string' ||
      !title.trim() ||
      title.length > 512 ||
      typeof description !== 'string' ||
      description.length > 200000 ||
      typeof row.recorded !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}(T.+)?$/.test(row.recorded) ||
      !Number.isFinite(Date.parse(row.recorded)) ||
      new Date(row.recorded.slice(0, 10)).toISOString().slice(0, 10) !== row.recorded.slice(0, 10)
    )
      return { name, error: 'invalid' };
    try {
      return {
        name,
        draft: {
          title,
          description,
          recorded: new Date(row.recorded).toISOString(),
          video,
          thumbnail,
          meta: metadataOf(row, fields)
        }
      };
    } catch {
      return { name, error: 'fields' };
    }
  });
};

export { readFolder, type ImportRow };
