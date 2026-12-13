import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { releaseVersion } from './release-version.mjs';

const start = '<!-- videovault-release-notes:start -->';
const end = '<!-- videovault-release-notes:end -->';

/** Updates installation example versions and the managed release links, preserving the remaining overview. */
const overviewWithRelease = function (overview, release, repository, image) {
  const { version } = releaseVersion(release.tag_name);
  if (image) {
    const escapedImage = image.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const semver = 'v?\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?';
    overview = overview
      .replace(new RegExp(`(?<![\\w./-])(${escapedImage}:)${semver}(?![\\w.+-])`, 'g'), (_match, prefix) => `${prefix}${version}`)
      .replace(new RegExp(`(Use a specific release, e\\.g\\. )${semver}(?=:)`, 'g'), (_match, prefix) => `${prefix}${version}`);
  }
  const url = `https://github.com/${repository}/releases/tag/${release.tag_name}`;
  const section = `${start}\n## Release notes\n\n- [Latest stable release (${release.tag_name})](${url})\n- [Release notes for older versions](https://github.com/${repository}/releases)\n${end}`;
  const from = overview.indexOf(start);
  const to = overview.indexOf(end);
  if ((from === -1) !== (to === -1) || (from !== -1 && to < from)) throw new Error('Invalid managed release section in Docker Hub overview');
  const result = from === -1 ? `${overview.trimEnd()}\n\n${section}\n` : `${overview.slice(0, from)}${section}${overview.slice(to + end.length)}`;
  if (result.length > 25000) throw new Error('Docker Hub overview exceeds 25000 characters; shorten the existing overview before retrying');
  return result;
};

/** Publishes release links only for GitHub's current stable release, after a successful image publication. */
const publishDockerHubNotes = async function ({ repository, image, tag, username, token, githubToken, request = fetch }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !/^[a-z0-9][a-z0-9_-]*\/[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(image)) throw new Error('Invalid repository or Docker image');
  if (releaseVersion(tag).prerelease) return false;
  const call = async function (url, options, label) {
    const response = await request(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (response.status === 403 && label === 'Updating Docker Hub overview') {
      throw new Error(
        'Updating Docker Hub overview failed (HTTP 403): use a Docker Hub PAT with Read, Write & Delete permissions and an account allowed to edit this repository (Admin for organization repositories). Update the DOCKERHUB_TOKEN GitHub secret and rerun the Docker release job; the image has already been published.'
      );
    }
    if (!response.ok) throw new Error(`${label} failed (HTTP ${response.status})`);
    return response;
  };

  const latest = await (
    await call(
      `https://api.github.com/repos/${repository}/releases/latest`,
      {
        headers: { Accept: 'application/vnd.github+json', ...(githubToken ? { Authorization: `Bearer ${githubToken}` } : {}) }
      },
      'Reading GitHub Release'
    )
  ).json();
  if (latest.tag_name !== tag || latest.draft || latest.prerelease) return false;
  if (!username || !token) throw new Error('Docker Hub username and token are required');
  const auth = await (
    await call(
      'https://hub.docker.com/v2/auth/token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: username, secret: token })
      },
      'Docker Hub authentication'
    )
  ).json();
  if (typeof auth.access_token !== 'string' || !auth.access_token) throw new Error('Docker Hub returned no access token');
  const headers = { Authorization: `Bearer ${auth.access_token}`, 'Content-Type': 'application/json' };
  const endpoint = `https://hub.docker.com/v2/repositories/${image}`;
  const current = await (await call(endpoint, { headers }, 'Reading Docker Hub overview')).json();
  if (typeof current.full_description !== 'string') throw new Error('Docker Hub returned an invalid overview');
  const fullDescription = overviewWithRelease(current.full_description, latest, repository, image);
  if (fullDescription !== current.full_description) {
    await call(endpoint, { method: 'PATCH', headers, body: JSON.stringify({ full_description: fullDescription }) }, 'Updating Docker Hub overview');
  }
  return true;
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const updated = await publishDockerHubNotes({
    repository: process.env.GITHUB_REPOSITORY,
    image: process.env.DOCKERHUB_IMAGE,
    tag: process.env.RELEASE_TAG,
    username: process.env.DOCKERHUB_USERNAME,
    token: process.env.DOCKERHUB_TOKEN,
    githubToken: process.env.GH_TOKEN
  });
  console.log(updated ? 'Docker Hub overview synchronized with GitHub Release links.' : 'Overview unchanged: this is not the latest stable release.');
}

export { overviewWithRelease, publishDockerHubNotes };
