import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateReleaseNotes } from './release-notes.mjs';

const run = promisify(execFile);
const fixture = async function (callback) {
  const root = await mkdtemp(join(tmpdir(), 'vault-notes-'));
  const git = async function (...args) {
    return (await run('git', args, { cwd: root })).stdout.trim();
  };

  try {
    await git('init', '-b', 'main');
    await git('config', 'user.name', 'Release Test');
    await git('config', 'user.email', 'test@example.com');
    await git('commit', '--allow-empty', '-m', 'feat: initial version');
    await git('tag', 'v0.1.0');
    await callback(root, git);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};
const repository = 'example/project';
const release = { tag_name: 'v0.1.0', published_at: '2026-12-11T00:00:00Z', draft: false };

test('includes direct commits grouped by prefix, escaping Markdown and linking included commits', async () => {
  await fixture(async (root, git) => {
    await git('commit', '--allow-empty', '-m', 'fix(test): correct link');
    const sha = await git('rev-parse', 'HEAD');
    await git('commit', '--allow-empty', '-m', 'docs: <script> [link] & text');
    await git('commit', '--allow-empty', '-m', 'chores: bump version');
    await git('commit', '--allow-empty', '-m', 'Unprefixed change');
    const notes = await generateReleaseNotes({ root, repository, tag: 'v0.1.1', releases: [[release]] });
    assert(!notes.includes('initial version'));
    assert.match(notes, /### Fixes/);
    assert.match(notes, /### Documentation/);
    assert(!notes.includes('bump version'));
    assert(!notes.includes('### Maintenance'));
    assert.match(notes, /### Other changes/);
    assert(notes.includes(`https://github.com/${repository}/commit/${sha}`));
    assert(notes.includes('&lt;script&gt; \\[link\\] &amp; text'));
    assert(notes.includes('compare/v0.1.0...v0.1.1'));
  });
});

test('first release includes all history and empty ranges are explicit', async () => {
  await fixture(async (root) => {
    const first = await generateReleaseNotes({ root, repository, tag: 'v0.1.1' });
    assert(first.includes('feat: initial version'));
    assert(first.includes('commits/v0.1.1'));
    const empty = await generateReleaseNotes({ root, repository, tag: 'v0.1.1', releases: [release] });
    assert(empty.includes('No changes to include'));
  });
});

test('ignores chore, chores and refactor including breaking-change markers for 0.x releases', async () => {
  await fixture(async (root, git) => {
    for (const subject of ['chore: maintenance', 'chores(deps): update packages', 'refactor!: restructure code', 'chore(build)!: change tooling']) {
      await git('commit', '--allow-empty', '-m', subject);
    }
    const notes = await generateReleaseNotes({ root, repository, tag: 'v0.1.1', releases: [release] });
    assert(notes.includes('No changes to include in the release notes.'));
    assert(!notes.includes('###'));
    assert(notes.includes('compare/v0.1.0...v0.1.1'));
  });
});

test('includes ignored types only when marked as breaking for releases with major version at least one', async () => {
  await fixture(async (root, git) => {
    const excluded = ['chore: maintenance', 'chores(deps): update packages', 'refactor: restructure code'];
    const included = ['chore!: change tooling', 'chores(deps)!: replace dependency', 'refactor(core)!: change interface'];
    for (const subject of [...excluded, ...included]) {
      await git('commit', '--allow-empty', '-m', subject);
    }
    for (const tag of ['v1.0.0', 'v2.0.0-rc.1']) {
      const notes = await generateReleaseNotes({ root, repository, tag, releases: [release] });
      for (const subject of included) assert(notes.includes(subject));
      for (const subject of excluded) assert(!notes.includes(subject));
    }
  });
});

test('uses the latest published ancestor, ignoring drafts and releases on unrelated branches', async () => {
  await fixture(async (root, git) => {
    await git('checkout', '-b', 'other');
    await git('commit', '--allow-empty', '-m', 'feat: other branch');
    await git('tag', 'v0.9.0');
    await git('checkout', 'main');
    await git('commit', '--allow-empty', '-m', 'fix: direct main commit');
    const notes = await generateReleaseNotes({ root, repository, tag: 'v0.1.1', releases: [release, { tag_name: 'v0.9.0', published_at: '2026-12-12T00:00:00Z' }, { tag_name: 'v0.8.0', published_at: '2026-12-13T00:00:00Z', draft: true }] });
    assert(notes.includes('fix: direct main commit'));
    assert(!notes.includes('other branch'));
    assert(notes.includes('compare/v0.1.0...v0.1.1'));
    await assert.rejects(generateReleaseNotes({ root, repository, tag: 'v0.1.1', releases: [{ ...release, tag_name: 'v0.7.0' }] }));
  });
});

test('release publisher reads the prepared notes file instead of generating PR-only notes', async () => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), { encoding: 'utf8' });
  assert(workflow.includes('gh api --paginate --slurp'));
  assert(workflow.includes('node scripts/release-notes.mjs'));
  assert(workflow.includes('--notes-file release/notes.md'));
  assert(!workflow.includes('--generate-notes'));
});
