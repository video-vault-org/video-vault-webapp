import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { releaseVersion } from './release-version.mjs';

const run = promisify(execFile);
const headings = { feat: 'Features', fix: 'Fixes', perf: 'Performance', docs: 'Documentation', test: 'Tests', build: 'Build', ci: 'CI' };
const ignoredTypes = new Set(['chore', 'chores', 'refactor']);

const escapeMarkdown = function (text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_\[\]]/g, '\\$&');
};

/** Includes direct commits and merges, comparing against the latest published release on this history. */
const generateReleaseNotes = async function ({ root = process.cwd(), tag, repository, releases = [] }) {
  const { version } = releaseVersion(tag);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('Invalid GitHub repository');
  const git = async function (args) {
    return (await run('git', args, { cwd: root, maxBuffer: 16 * 1024 * 1024 })).stdout.trim();
  };

  let previous;
  const published = releases.flat().filter((release) => !release.draft && release.published_at && release.tag_name !== tag);
  published.sort((a, b) => b.published_at.localeCompare(a.published_at));
  for (const release of published) {
    try {
      releaseVersion(release.tag_name);
    } catch {
      continue;
    }
    const ref = `refs/tags/${release.tag_name}`;
    // Missing tags indicate an incomplete checkout: fail rather than silently produce an incorrect range.
    await git(['rev-parse', '--verify', `${ref}^{commit}`]);
    const ancestry = await run('git', ['merge-base', '--is-ancestor', ref, 'HEAD'], { cwd: root }).then(
      () => true,
      (error) => {
        if (error.code === 1) return false;
        throw error;
      }
    );
    if (ancestry) {
      previous = release.tag_name;
      break;
    }
  }
  const log = await git(['log', '--reverse', '--format=%H%x00%s', previous ? `refs/tags/${previous}..HEAD` : 'HEAD']);
  const groups = new Map();
  for (const line of log.split('\n').filter(Boolean)) {
    const [sha, subject] = line.split('\0');
    const match = /^([a-z]+)(?:\([^)]*\))?(!)?:/.exec(subject);
    const type = match?.[1];
    const breaking = Boolean(match?.[2]);
    if (ignoredTypes.has(type) && (!breaking || version.startsWith('0.'))) continue;
    const heading = Object.hasOwn(headings, type) ? headings[type] : 'Other changes';
    if (!groups.has(heading)) groups.set(heading, []);
    groups.get(heading).push(`- ${escapeMarkdown(subject)} ([${sha.slice(0, 7)}](https://github.com/${repository}/commit/${sha}))`);
  }
  const sections = [...groups].map(([heading, entries]) => `### ${heading}\n\n${entries.join('\n')}`);
  const comparison = previous ? `compare/${previous}...${tag}` : `commits/${tag}`;
  return `## What's changed\n\n${sections.join('\n\n') || 'No changes to include in the release notes.'}\n\n**Full changelog:** https://github.com/${repository}/${comparison}\n`;
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const releases = JSON.parse(await readFile(process.argv[3], { encoding: 'utf8' }));
  const notes = await generateReleaseNotes({ tag: process.argv[2], releases, repository: process.env.GITHUB_REPOSITORY });
  await writeFile(process.argv[4], notes, { encoding: 'utf8' });
}

export { generateReleaseNotes };
