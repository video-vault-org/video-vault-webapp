import { validateMetadata } from '../components/MetadataFields';
import type { MetaField } from './types';
import type { Draft } from './videoUpload';

type ImportRow = { name: string; draft?: Draft; error?: 'media' | 'fields' | 'invalid' };

const rowKeys = new Set(['title', 'description', 'recorded', 'videoFile', 'thumbnailFile', 'meta']);

const metadataOf = function (row: Record<string, unknown>, fields: MetaField[]) {
  // Reject misplaced fields instead of silently discarding metadata during import.
  if (Object.keys(row).some((key) => !rowKeys.has(key))) throw new Error('fields');
  const meta = row.meta === undefined ? {} : row.meta;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('fields');
  for (const [key, value] of Object.entries(meta)) {
    const field = fields.find((candidate) => candidate.key === key);
    if (!field || field.multiple !== Array.isArray(value)) throw new Error('fields');
    const type = field.type === 'number' || field.type === 'boolean' ? field.type : 'string';
    if (Array.isArray(value) && value.some((entry) => typeof entry !== type)) throw new Error('fields');
  }
  return validateMetadata(fields, meta as Record<string, unknown>);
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
    const title = row.title;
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
