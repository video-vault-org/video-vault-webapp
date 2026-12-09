import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImagesConfig, imagesConfigSchema } from './config/ImagesConfig';
import { DEFAULT_APP_TITLE } from '@/app/config/AppConfig';
import { setPageTitle } from '@/util/html';

interface PreparedFrontend {
  html: string;
  images: ReadonlyMap<string, Buffer>;
  version: string;
}

const imageNames = ['icon-192.png', 'icon-32.png', 'icon-512.png', 'logo.png'];

/** Reads ./conf/images.json; missing files return null, malformed or unreadable files throw. Startup defaults to the default image set. */
const loadConfig = async function (): Promise<ImagesConfig | null> {
  try {
    return imagesConfigSchema.parse(JSON.parse(await readFile('./conf/images.json', 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw error;
  }
};

/** Validates and saves the chosen prefix in ./conf/images.json. */
const saveConfig = async function (config: ImagesConfig): Promise<void> {
  const validated = imagesConfigSchema.parse(config);
  await mkdir('./conf', { recursive: true });
  await writeFile('./conf/images.json', JSON.stringify(validated, null, 4), 'utf8');
};

/** Lists distinct, complete image sets in deterministic order. Directories and symbolic links are excluded. */
const listImageSets = async function ({ imageDirectory = './img' }: { imageDirectory?: string } = {}): Promise<string[]> {
  const entries = await readdir(imageDirectory, { withFileTypes: true });
  const files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
  return [...files]
    .filter((name) => name.endsWith('.logo.png'))
    .map((name) => name.slice(0, -'.logo.png'.length))
    .filter((prefix) => imagesConfigSchema.safeParse({ prefix }).success && imageNames.every((name) => files.has(`${prefix}.${name}`)))
    .sort();
};

/**
 * Prepares static branding before listening, using the configured prefix or default.
 * Returns escaped HTML/OG titles, image buffers at fixed public URLs and their content version without writing any files.
 * The footer always uses default.logo.png as videovault-logo.png, included in the image version.
 * Repeated starts with identical HTML and images produce the same version; prefix names and timestamps do not affect it.
 * The HTTP layer generates the worker from its integrity-verified template using this version.
 * @returns The in-memory HTML, images and SHA-256 version used in the service worker cache name.
 */
const prepareFrontend = async function ({
  staticDirectory = './public',
  imageDirectory = './img',
  prefix,
  title = DEFAULT_APP_TITLE
}: { staticDirectory?: string; imageDirectory?: string; prefix?: string; title?: string } = {}): Promise<PreparedFrontend> {
  const config = imagesConfigSchema.parse({ prefix: prefix ?? (await loadConfig())?.prefix ?? 'default' });
  if (!(await listImageSets({ imageDirectory })).includes(config.prefix)) throw new Error(`Image set "${config.prefix}" is missing or incomplete in ${imageDirectory}`);
  const images = await Promise.all(imageNames.map(async (name) => ({ name, data: await readFile(join(imageDirectory, `${config.prefix}.${name}`)) })));
  images.push({ name: 'videovault-logo.png', data: await readFile(join(imageDirectory, 'default.logo.png')) });
  const html = setPageTitle(await readFile(join(staticDirectory, 'index.html'), 'utf8'), title);
  const hash = createHash('sha256');
  hash.update(html);
  for (const { name, data } of images) hash.update(name).update('\0').update(String(data.length)).update('\0').update(data);
  const version = hash.digest('hex');
  return { html, images: new Map(images.map(({ name, data }) => [`/${name}`, data])), version };
};

export { loadConfig, saveConfig, listImageSets, prepareFrontend, PreparedFrontend };
