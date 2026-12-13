# Docker and releases

## Container layout

The multi-stage image uses Node.js 26 on Debian Bookworm and runs as the unprivileged `node` user (UID/GID 1000). Build tools and development dependencies stay out of the final image. Production dependencies, including native Argon2, are installed for the target CPU. Published images support `linux/amd64` and `linux/arm64`.

The backend serves HTTP on **3210 inside the container**. TLS terminates **outside the application container**, at an existing reverse proxy such as Caddy, nginx or Traefik. There is no HTTPS implementation in the backend and no certificate management in the image.

`compose.yaml` publishes `127.0.0.1:3210` on the host by default. This is suitable for a proxy on the same host with HTTPS for browser access. `VIDEO_VAULT_HTTP_PORT=4000` changes the host mapping to `127.0.0.1:4000`; the container port remains 3210. Example for a host-installed Caddy:

```caddyfile
videos.example.com {
    reverse_proxy 127.0.0.1:3210
}
```

Configure the proxy upload limits and timeouts for the combined video/thumbnail size, and allow HTTP Range requests for playback and downloads.

If downloads are unusually slow over HTTP/3, see [HTTP/3 and slow downloads](../README.md#recommendation-on-using-http3). Suboptimal server/OS settings or network handling of UDP/QUIC can reduce throughput. HTTP/3 offers little expected benefit for VideoVault's large, mostly sequential media transfers; disabling it while retaining HTTP/2 is recommended when QUIC troubleshooting is unwanted or too time-consuming. The linked section includes a Caddy configuration example.

For CSRF origin checks and absolute Open Graph image URLs, the proxy must overwrite `X-Forwarded-Host` and `X-Forwarded-Proto` with the public host and protocol. Set `VIDEO_VAULT_TRUST_PROXY` in the Compose environment or `.env` to the proxy's source IP/CIDR as seen by the application container; Compose passes this setting into the container. For a host-installed proxy using the published port this is typically the Docker bridge gateway, not `127.0.0.1`. Trust only the proxy address or a controlled proxy network. By default, only proxies connecting from `127.0.0.1` or `::1` are trusted. A non-empty setting replaces that list entirely; an unset or blank setting retains the loopback default. Forwarded headers from other addresses are ignored, and the direct request's host and protocol are used instead.

If the proxy is another container, attach it to the same Docker network and forward to `app:3210`. The loopback host port is not reachable as `localhost` from a separate container. You can remove the published port entirely when using only a shared proxy network. The production container uses Secure session cookies and requires an HTTPS reverse proxy for browser access. The optional non-Secure cookie exception is restricted to local development outside production mode.

All instance data lives in the `video-vault-data` volume mounted at `/data`: configuration, `.salt`, SQLite database, local storage, temporary uploads and custom branding sets under `img/`. Default branding is refreshed from the image at each invocation; custom prefixes are retained. Static application files live separately in `/opt/video-vault/public`; the entire directory is read-only. Titles, selected image bytes and the versioned service worker are prepared in memory at startup. Do not mount an empty directory over that static path.

Back up the data volume and any external database/S3 data consistently. Do not delete `.salt` or run `docker compose down -v` unless you intend to delete the installation. If you use a host bind mount instead of a named volume, make its directory writable by UID/GID 1000. Keep database and local storage paths relative to `/data`, or explicitly mount any other chosen paths. A database hostname such as `localhost` refers to this container, not the Docker host or a different container.

The image includes an HTTP health check against `/bootstrap`; Compose forwards termination through its init process and allows 60 seconds for graceful shutdown. Logs go to stdout/stderr as JSON when no terminal is attached. The service has no Linux capabilities and cannot acquire new privileges in the provided Compose configuration.

## Build and initialize locally

```sh
npm run docker:build
# Equivalent: docker build -t video-vault:local .

docker compose run --rm app config:init
docker compose run --rm app meta:init      # optional
docker compose run --rm app frontend:init  # optional
docker compose run --rm app admin:init

docker compose up -d --no-build
docker compose logs -f app
```

The `run` commands are interactive and use the same persistent volume as the server. `config:init` defaults to SQLite and local storage, which work directly with this layout. `admin:init` creates the initial account; the first browser sign-in generates and wraps the shared archive keys.

## Run a published image

Set the image explicitly, for example in a local `.env` beside `compose.yaml`.<br>
Replace `<namespace>` below with the desired namespace, `johanna1988` for the official image, your own Docker Hub namespace for a self-pushed image.<br>
Replace `<version>` below with the desired published version (without a leading `v`):

```dotenv
VIDEO_VAULT_IMAGE=<namespace>/video-vault:<version>
VIDEO_VAULT_HTTP_PORT=3210
```

Then pull before initializing a new installation:

```sh
docker compose pull app
docker compose run --rm --no-deps app config:init
docker compose run --rm --no-deps app admin:init
docker compose up -d --no-build
```

For an existing installation, back up first, change the pinned version, run `docker compose pull app` and `docker compose up -d --no-build`. Initialization is not repeated. Custom branding can be copied into `/data/img` and selected with `frontend:init`. This development application has no automatic schema migrations; schema changes may require recreating the database.

## Push manually
To push manually, first create your Docker Hub repository, then authenticate interactively (credentials must never be build arguments):

```sh
VERSION='<version>' # Replace with the version matching the source package manifests.
docker login
docker buildx build --platform linux/amd64,linux/arm64 \
  -t "your-namespace/video-vault:$VERSION" --push .
```

The official GitHub workflow also publishes version labels, build provenance and an SBOM.

## Prepare Docker Hub and GitHub

1. Create a Docker Hub account or organization and a repository, for example `your-namespace/video-vault`. Choose public or private visibility. Users must log in to pull a private image.
2. Create a Docker Hub personal access token with **Read, Write & Delete**, owned by an account allowed to push images and edit the repository overview (repository Admin for organization repositories). Image pushes alone need only Read & Write, but the overview update requires the broader token permissions. The workflow never deletes repositories or images. Use a token rather than your password.
3. In the GitHub repository, open **Settings → Secrets and variables → Actions → Secrets** and add:
   - `DOCKERHUB_USERNAME`: the Docker Hub login username of the token owner.
   - `DOCKERHUB_TOKEN`: that access token.
4. Under the **Variables** tab, add `DOCKERHUB_IMAGE`, for example `your-namespace/video-vault` (lowercase, without a tag or registry prefix).
5. Enable GitHub Actions and permit the pinned official `actions/*` and `docker/*` actions if your organization restricts actions. The release job requests `contents: write` for the built-in `GITHUB_TOKEN`; repository/organization policies and tag rules must allow it to create `v*` tags, Releases and release assets. No GitHub personal access token is needed.
6. Commit and push the workflow and supporting files to the default branch. Manual workflows appear in Actions once present on that branch.

## Publish a version

Frontend and backend must use the same release version. Before each release, update both `package.json` files, both lockfiles (including their root package entries) and the OpenAPI version in `lib/http/documentation.ts` together, and commit the changes. ZIP packaging and Docker publication reject mismatching package versions.

In **Actions → Release ZIP and Docker → Run workflow**, select the default branch and enter a version matching both package manifests, such as `1.2.3` or `1.3.0-rc.1`. A leading `v` is accepted. The workflow:

1. Checks that the requested version matches backend, frontend and both lockfiles, refuses an existing version tag, installs locked dependencies, runs lint, backend/frontend tests and packaging tests.
2. Builds the complete backend and frontend.
3. Creates `video-vault-v<version>.zip` and its `.sha256` checksum, using only built application files, default branding, package manifests, DynamoDB definitions and documentation. The ZIP contains no instance data or `node_modules`; recipients install the production dependencies on their own platform. Installation instructions are included as `INSTALL.md`.
4. Creates the Git tag `v<version>` at the exact source commit and a GitHub Release with both files and release notes generated from commits since the latest published release on the source history (including direct pushes). Entries are grouped by commit prefixes such as `feat:`, `fix:` and `docs:`, with a link to each included commit. Commits with `chore:`, `chores:` or `refactor:` prefixes (including scopes) are omitted. For release versions with a major version of at least 1, commits marked with `!` (for example `refactor(core)!:`) are included; for `0.x` releases they remain omitted. Without an earlier release, the same filtering applies to the full history.
5. Calls **Docker release** explicitly to build and push both CPU variants from that same commit. This explicit call is necessary because a Release created by `GITHUB_TOKEN` does not trigger a separate release-event workflow.

The Docker workflow does not generate a separate changelog or calculate a new version. It builds the same source tag as the GitHub Release, verifies that its version matches both packages and lockfiles, and labels the image with that version and commit. The GitHub Release notes describe both the ZIP and Docker image. After a successful image publication, the workflow adds links to the current stable GitHub Release notes and the Releases page for older versions in a managed section of the Docker Hub overview, preserving the existing description. The same update sets the version in the “Use a specific release, e.g.” sentence and versioned references to the configured image in the installation examples to the current release version. Retries replace the managed section instead of duplicating it; older releases and prereleases do not overwrite the overview. The change lists themselves remain on GitHub. The overview update uses the existing Docker Hub credentials; their owner must also be allowed to edit the repository overview. An API error fails the workflow, but leaves the already published image available. For `Updating Docker Hub overview failed (HTTP 403)`, check the PAT permissions and repository access described above, update the `DOCKERHUB_TOKEN` GitHub secret, and rerun the failed Docker job.

A stable image receives `<version>` and `v<version>`; the image for GitHub's current latest stable Release also receives `latest`. Pre-releases receive their exact version tags and never `latest`. Rebuilding an older Release does not roll back `latest`.

The **Also publish the Docker Hub image** checkbox defaults to `enabled`. Disable it for ZIP-only releases. ZIP publication and Docker publication are separate steps: a Docker failure does not undo an already published ZIP or tag. Fix the credentials/build issue and run **Docker release** manually with the existing `v<version>` tag to retry; do not rerun the ZIP workflow with that version.

**Docker release** also runs for GitHub Releases published manually in the UI, provided their tags match the version format. That path publishes the image only; use the combined workflow for ZIP assets and automatic tagging. There are no pushes on ordinary commits or pull requests.

To package a local build without publishing:

```sh
npm ci --ignore-scripts
npm rebuild argon2 esbuild
npm --prefix frontend ci --ignore-scripts
npm --prefix frontend rebuild esbuild
npm run build
VERSION="$(node -p "require('./package.json').version")"
npm run release:zip -- "$VERSION"
```

This needs the `zip` command (and `unzip` for packaging tests); GitHub's Ubuntu runner includes both. Output goes to ignored `release/`. Verify a downloaded ZIP with `sha256sum -c video-vault-v<version>.zip.sha256`, extract it and follow `INSTALL.md`. The complete workflows require Docker for the integration tests; GitHub-hosted Ubuntu runners provide it.

## Build integrity and repository settings

The workflows install from both lockfiles with lifecycle scripts disabled, then explicitly rebuild only Argon2 and esbuild. The backend audit first checks runtime dependencies with `npm audit --omit=dev` without exceptions, then checks the full dependency tree with the documented `.nsprc` exceptions for development-only, unreachable or deliberately crafted tooling inputs. These exceptions never suppress the runtime-only check. A passing full-tree audit does not imply zero reported advisories; review each exception when tooling or its input sources change. Dependency code still runs during compilation and tests: lockfile checksums, audits and a signed provenance record establish consistency and origin, not an automatic security review. Dependabot proposes npm, Action and Docker updates weekly; changes are reviewed rather than merged automatically.

Every external Action uses a full commit SHA. Docker defaults to verified multi-platform Node image digests. To change the runtime version, update **both** `NODE_BUILD_IMAGE` and `NODE_RUNTIME_IMAGE` defaults in the Dockerfile, retaining digest pins and matching Node/Debian versions. The runtime user cannot replace compiled code or any files in `public/`, including HTML, images, executable assets, the integrity manifest and worker template. Startup branding is prepared entirely in memory. Keep this separation when using a source/ZIP installation too.

The release workflow builds and tests with a read-only GitHub token. A fresh publisher job downloads the archive without running repository code or installing dependencies, verifies its checksum and creates a GitHub/Sigstore provenance attestation. The Docker workflow accepts only version tags whose source commit belongs to the default branch; it publishes BuildKit provenance, an SBOM and a GitHub attestation for the image digest. Reusable-workflow permissions explicitly allow attestation generation. These jobs are configured in the repository; their actual execution and signed output require a GitHub release run.

Configure the controls owned by GitHub and your accounts separately:

- Protect the default branch and `v*` release tags against direct changes, force-pushes and deletion. Require the QA check and review for workflow, Dockerfile, lockfile and build-script changes; define trusted CODEOWNERS if several people maintain the repository.
- Require strong two-factor authentication/passkeys on GitHub and Docker Hub. Limit who may edit workflows, publish tags or access the least-privileged Docker Hub token. Rotate or revoke credentials after suspected compromise.
- Set the default Actions token permission to read-only and restrict allowed Actions to the pinned official publishers. Workflow-specific publishing permissions are already declared. Attestations need `id-token: write` and `attestations: write`; verify that organization policies allow them. GitHub's plan restrictions for private repositories also apply.
- Keep HTTPS termination, server accounts, deployment credentials and host updates under operator control. Do not give the runtime process permission to write code or integrity metadata; ordinary Linux processes running as the same Unix user can otherwise replace each other's writable files.

Verify downloaded artifacts **before** running them. For a ZIP, the checksum detects accidental changes; the attestation additionally verifies the GitHub repository/workflow identity:

```sh
VERSION='<version>' # Replace with the version of the downloaded release.
sha256sum -c "video-vault-v${VERSION}.zip.sha256"
gh attestation verify "video-vault-v${VERSION}.zip" --repo video-vault-org/video-vault-webapp --signer-workflow video-vault-org/video-vault-webapp/.github/workflows/release.yml
```

For an image, prefer the exact release digest and verify its provenance rather than relying only on a mutable tag:

```sh
gh attestation verify oci://docker.io/YOUR_NAMESPACE/video-vault@sha256:RELEASE_DIGEST --repo video-vault-org/video-vault-webapp --signer-workflow video-vault-org/video-vault-webapp/.github/workflows/docker-release.yml
```

For a stricter verification policy, add `--source-digest EXPECTED_REVIEWED_COMMIT` to require the exact source commit you reviewed; matching a repository name alone is not enough. For a fork, replace the repository and workflow identities with the identities you trust. See [GitHub attestation verification](https://cli.github.com/manual/gh_attestation_verify) and [repository hardening](https://docs.github.com/en/actions/security-guides/security-hardening-for-github-actions).

The frontend build emits `.frontend-integrity.json` alongside the immutable assets. The server verifies all listed files before accepting executable frontend HTML, keeps verified asset bytes in memory and generates the service worker from the verified template with a 64-character hexadecimal branding version. HTML titles and selected images are also prepared in memory. These snapshots are served unchanged until restart; no static build files are written. Missing or mismatched executable assets stop startup. Always deploy the complete matching build, including dotfiles; do not hand-edit generated JavaScript, WASM or the manifest. Rebuild and restart after code changes. Branding changes continue to use the initialization CLI and server startup.

CSP allows only the pinned app entry (hash + SRI), its trusted imports and same-origin workers; JavaScript inline handlers and general `eval` are disallowed. WebAssembly remains enabled for Argon2/MediaInfo. Outgoing app connections are limited to this instance and the Have I Been Pwned range endpoint (plus local data URLs used by WASM). Application style attributes remain allowed for progress/layout; Swagger additionally needs its own inline stylesheet. A different CSP/header added by a reverse proxy must not unintentionally block these required resources. A fully compromised host or trusted build system can replace code and its trust metadata together; these measures do not provide an independent client trust anchor.
