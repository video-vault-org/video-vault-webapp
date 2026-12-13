import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { overviewWithRelease, publishDockerHubNotes } from './dockerhub-notes.mjs';

const release = { tag_name: 'v0.1.1', body: '### Fixes\n\n- Correct download', prerelease: false, draft: false };
const repository = 'example/project';
const options = { repository, image: 'example/image', tag: 'v0.1.1', username: 'example', token: 'private-pat', githubToken: 'github-pat' };

const mockHub = function ({ latest = release, overview = '# Existing overview\n', status = 200 } = {}) {
  const calls = [];
  const request = async function (url, init) {
    calls.push({ url, ...init });
    const value = url.includes('api.github.com') ? latest : url.endsWith('/auth/token') ? { access_token: 'hub-bearer' } : { full_description: overview };
    return new Response(JSON.stringify(value), { status });
  };

  return { calls, request };
};

test('preserves overview content and replaces only the managed notes section on subsequent releases', () => {
  const first = overviewWithRelease('# Product\n\nInstall instructions.\n', release, repository);
  assert(first.startsWith('# Product\n\nInstall instructions.\n'));
  assert(first.includes('[Latest stable release (v0.1.1)](https://github.com/example/project/releases/tag/v0.1.1)'));
  assert(first.includes('[Release notes for older versions](https://github.com/example/project/releases)'));
  assert(!first.includes(release.body));
  const next = overviewWithRelease(`${first}\nManually maintained footer.`, { ...release, tag_name: 'v0.1.2', body: 'New notes' }, repository);
  assert(next.includes('Install instructions.'));
  assert(next.endsWith('Manually maintained footer.'));
  assert(!next.includes('releases/tag/v0.1.1'));
  assert(next.includes('releases/tag/v0.1.2'));
  assert(!next.includes('New notes'));
  assert.equal(next.split('<!-- videovault-release-notes:start -->').length, 2);
});

test('updates the release example and all matching image versions while preserving other text and images', () => {
  const overview = `Use a specific release, e.g. 0.1.1:

docker pull example/image:0.1.1
docker run example/image:0.1.1 config:init
docker run example/image:0.1.1 admin:init
other/image:0.1.1
otherexample/image:0.1.1
example/image-tools:0.1.1
example/image:latest
Unrelated version 0.1.1`;
  const updated = overviewWithRelease(overview, { ...release, tag_name: 'v0.2.0' }, repository, 'example/image');
  assert(updated.includes('Use a specific release, e.g. 0.2.0:'));
  assert.equal(updated.match(/example\/image:0\.2\.0/g).length, 3);
  assert(updated.includes('other/image:0.1.1'));
  assert(updated.includes('otherexample/image:0.1.1'));
  assert(updated.includes('example/image-tools:0.1.1'));
  assert(updated.includes('example/image:latest'));
  assert(updated.includes('Unrelated version 0.1.1'));
  assert.equal(overviewWithRelease(updated, { ...release, tag_name: 'v0.2.0' }, repository, 'example/image'), updated);
});

test('does not embed release text and refuses malformed sections or an oversized overview without deleting content', () => {
  const notes = overviewWithRelease('', { ...release, body: 'a'.repeat(13000) }, repository);
  assert(!notes.includes('a'.repeat(100)));
  const oldSection = '<!-- videovault-release-notes:start -->\nOld embedded change list\n<!-- videovault-release-notes:end -->';
  assert(!overviewWithRelease(oldSection, release, repository).includes('Old embedded change list'));
  assert.throws(() => overviewWithRelease('<!-- videovault-release-notes:start -->', release, repository), /Invalid managed/);
  assert.throws(() => overviewWithRelease('a'.repeat(25000), release, repository), /exceeds/);
});

test('reads latest GitHub release and current Docker overview, authenticates with PAT and patches only full_description', async () => {
  const hub = mockHub({ overview: 'Use a specific release, e.g. 0.1.0:\ndocker pull example/image:0.1.0\n' });
  assert.equal(await publishDockerHubNotes({ ...options, request: hub.request }), true);
  assert.equal(hub.calls.length, 4);
  assert.equal(hub.calls[0].headers.Authorization, 'Bearer github-pat');
  assert.deepEqual(JSON.parse(hub.calls[1].body), { identifier: 'example', secret: 'private-pat' });
  assert.equal(hub.calls[3].method, 'PATCH');
  assert.equal(hub.calls[3].headers.Authorization, 'Bearer hub-bearer');
  const body = JSON.parse(hub.calls[3].body);
  assert.deepEqual(Object.keys(body), ['full_description']);
  assert(body.full_description.startsWith('Use a specific release, e.g. 0.1.1:'));
  assert(body.full_description.includes('docker pull example/image:0.1.1'));
  assert(body.full_description.includes('releases/tag/v0.1.1'));
  assert(body.full_description.includes('[Release notes for older versions]'));
  assert(!body.full_description.includes(release.body));
  const same = mockHub({ overview: body.full_description });
  await publishDockerHubNotes({ ...options, request: same.request });
  assert(!same.calls.some((call) => call.method === 'PATCH'));
});

test('older releases and prereleases do not change the overview or send Docker credentials', async () => {
  const hub = mockHub({ latest: { ...release, tag_name: 'v0.2.0' } });
  assert.equal(await publishDockerHubNotes({ ...options, request: hub.request }), false);
  assert.equal(hub.calls.length, 1);
  hub.calls.length = 0;
  assert.equal(await publishDockerHubNotes({ ...options, tag: 'v0.2.0-rc.1', request: hub.request }), false);
  assert.equal(hub.calls.length, 0);
});

test('API errors are reported without echoing credentials and do not trigger writes', async () => {
  const hub = mockHub({ status: 403 });
  await assert.rejects(publishDockerHubNotes({ ...options, request: hub.request }), /^Error: Reading GitHub Release failed \(HTTP 403\)$/);
  assert.equal(hub.calls.length, 1);
  const authFailure = mockHub();
  const request = async function (url, init) {
    return url.endsWith('/auth/token') ? new Response('secret-response', { status: 401 }) : authFailure.request(url, init);
  };

  await assert.rejects(publishDockerHubNotes({ ...options, request }), /^Error: Docker Hub authentication failed \(HTTP 401\)$/);
  assert(!authFailure.calls.some((call) => call.method === 'PATCH'));
});

test('explains overview permission failures without exposing credentials', async () => {
  const hub = mockHub();
  const request = async function (url, init) {
    return init.method === 'PATCH' ? new Response('private-error-body', { status: 403 }) : hub.request(url, init);
  };

  await assert.rejects(publishDockerHubNotes({ ...options, request }), (error) => {
    assert(error.message.includes('Read, Write & Delete'));
    assert(error.message.includes('DOCKERHUB_TOKEN'));
    assert(error.message.includes('image has already been published'));
    assert(!error.message.includes('private-error-body'));
    assert(!error.message.includes(options.token));
    return true;
  });
});

test('Docker workflow synchronizes notes only after building and attesting the image', async () => {
  const workflow = await readFile(new URL('../.github/workflows/docker-release.yml', import.meta.url), { encoding: 'utf8' });
  assert(workflow.indexOf('run: node .release-tools/scripts/dockerhub-notes.mjs') > workflow.indexOf('name: Attest the published image'));
  assert(workflow.includes('ref: ${{ github.workflow_sha }}'));
  assert(workflow.includes('DOCKERHUB_TOKEN: ${{ secrets.DOCKERHUB_TOKEN }}'));
});
