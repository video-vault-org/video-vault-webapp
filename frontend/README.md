# VideoVault frontend

The frontend and backend share one application version, declared in their `package.json` files. Keep both package manifests and lockfiles in sync; see the [release guide](../docker/README.md#publish-a-version).

Independent React + TypeScript + Vite project. German and English interfaces, with a service worker for installation, offline app assets, and authenticated decrypted range streaming.

## Install and run

From the repository root:

```sh
npm ci --ignore-scripts
npm rebuild argon2 esbuild
npm --prefix frontend ci --ignore-scripts
npm --prefix frontend rebuild esbuild
npm run build
npm start
```

The root build compiles the backend, builds `frontend/dist`, and copies it to `public`. Existing unrelated public files are preserved; generated assets are replaced. No CDN is used for application dependencies, fonts, crypto or MediaInfo's WASM.

For UI development use `npm --prefix frontend run dev` alongside the backend on port 3210 (the default), started with `HOST=127.0.0.1 VIDEO_VAULT_INSECURE_LOCAL_COOKIES=true npm start` outside production mode. For a different backend port, set `BACKEND_URL`, e.g. `BACKEND_URL=http://localhost:4000 npm --prefix frontend run dev`. Vite proxies `/api`, `/login`, `/session`, `/bootstrap` and the fixed footer image `/videovault-logo.png`. The service worker is production-only: use the full build/backend for testing playback, downloads and offline reloads. Deploy with HTTPS; localhost is supported for development.

The production service worker is a self-contained classic script, including its range parser. It does not require module-service-worker support (which Firefox 139 lacks). For local HTTP cookies, explicitly enable the development exception above. The service worker and Web Crypto support `http://localhost:3210` and HTTP loopback addresses without a certificate; browsers treat them as secure contexts. Other network hosts require HTTPS for service workers and Web Crypto. No browser security checks are bypassed. Registration failures are reported in the browser console as well as in the UI.

## Server port

`npm start` asks for the server port in an interactive terminal. Press Enter to use **3210**. The choice applies to that start and is not saved. Without an interactive terminal (including redirected output), startup uses 3210 automatically.

To start without a prompt, set `VIDEO_VAULT_PORT`, for example `VIDEO_VAULT_PORT=4000 npm start`. The previous `PORT` variable is no longer used. Values must be integers from 0 to 65535; 0 requests an automatically assigned port. The interactive prompt accepts ports 1–65535. Code calling `startServer({ port })` explicitly takes precedence over the environment and skips the prompt.

## Custom logo and icons

Place complete PNG sets in the repository's `img/` directory. The included set is `default.logo.png`, `default.icon-32.png`, `default.icon-192.png` and `default.icon-512.png`. For another set, copy all four names with another prefix, for example `fm.logo.png` and `fm.icon-32.png` (plus the 192/512 icons). Prefixes use letters, digits, hyphens and underscores, start with a letter or digit and have at most 64 characters. Use the indicated pixel sizes for icons.

After building the backend, run `npm run frontend:init` to select a complete set. The CLI saves `{ "prefix": "fm" }` in `conf/images.json` and confirms before replacing an existing selection. Missing configuration uses `default`; an explicitly selected missing or incomplete set stops startup with an error.

On each server start, the selected images are copied into the static directory under the fixed names `logo.png` and `icon-*.png`. The header uses the selected logo; the “Powered by VideoVault” footer always uses `default.logo.png`, copied separately to `videovault-logo.png`. Keep that original file even when using another image set. The server needs write access to that directory and read access to `img/`. The build supplies an immutable `.sw.template.js`; startup stamps its working `sw.js` with an SHA-256 version derived from the selected filenames and file contents, including the original footer logo. No frontend rebuild is required to change images: select the set and restart the server. Identical contents retain the same version across restarts, regardless of prefix or timestamps.

The service worker combines the build and image versions in its cache name and fetches precached resources with `cache: 'reload'`. Successful activation removes old app caches, preserving unrelated caches and the encrypted IndexedDB catalog. An installed update activates automatically once all video views across tabs are closed and all video downloads have finished. Even a paused player delays activation. A notice appears while either activity blocks the update. The app does not force a page reload, so already rendered pages pick up new frontend code on the next navigation or reload. The hidden worker template is excluded from precaching and public HTTP access. Bootstrap remains unchanged.

## Tests

```sh
npm --prefix frontend test
npm --prefix frontend run check
# Browser tests use the production build and an isolated backend fixture:
npm run build
cd frontend
npx playwright install chromium
npm run test:browser
```

An installed Chromium can be selected using `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/path/to/chrome`. Set `PLAYWRIGHT_BROWSER=firefox` to test with Playwright Firefox; an appropriate patched Firefox binary can be selected with `PLAYWRIGHT_FIREFOX_EXECUTABLE`. The browser tests use only an in-memory database and a temporary directory. Their deliberately public test credentials are **not** installed in the application's database. Production configuration, `.salt`, storage are untouched. External password lookup is stubbed in tests.

## Catalog and imports

Click a thumbnail to request playback, or choose its title for details. Use the heart to keep a local favorite. The gallery remembers the sort order in this browser. Add several values to a filter and choose whether any or all must match. A timestamp such as `01:20` in a description or comment jumps to that position. Use one timestamp and chapter title per line in the description to populate the chapter list.

Editors can select a folder containing a root-level `videos.json` array and the referenced files. For example:

```json
[
  {
    "title": "At the lake",
    "recorded": "2026-07-14",
    "description": "00:00 Arrival\n00:45 Swimming",
    "videoFile": "clips/lake.mp4",
    "thumbnailFile": "covers/lake.jpg",
    "meta": { "location": "Lake Geneva", "activities": ["Swimming", "Hiking"] }
  }
]
```

Use `title` for the video title. Put all custom fields inside `meta`. The example assumes a text field called `location` and a multi-value text field called `activities`. The **Import folder** dialog generates a sample for your archive with the actual field keys, types and dropdown choices. Include all required fields. Use JSON arrays for multi-value fields, even for one value. Use JSON numbers and booleans without quotes, and ISO strings for dates and times. If no fields are configured, use `"meta": {}`.

Review errors per row. The importer skips recognized duplicates and continues with the remaining files.

## Storage and security

- The session credential exists only in a host-only HttpOnly Secure cookie. localStorage keeps public session expiry metadata, bootstrap, display preferences, favorites, sync time and the user profile (wrapped keys only). CSRF tokens stay in memory; all writes include them as a header. Every reload asks for the password to unlock locally. No plaintext password or unlocked master key is persisted.
- IndexedDB stores raw encrypted video records, a synchronization watermark, and encrypted fetched thumbnails per instance/user. Titles and descriptions are decrypted in memory after HMAC verification. Ordinary metadata and recorded are not encrypted.
- Initial sync uses `/api/video/0`; subsequent sync uses the maximum received `lastModified`. Permanent, unverified video tombstones arrive in the same delta response and remove offline entries and cached encrypted thumbnails. Their timestamps advance the watermark; no separate ID catalog request is needed. The timestamp protocol is not a transactional change log and assumes correctly increasing client timestamps.
- Filtering and sorting operate locally. Arrays compare lexicographically in stored order using each field's type; missing/empty values sort last. Text compares case-insensitively after NFC normalization, with ID as a deterministic tiebreaker.
- Use the video view to save encrypted video copies for offline playback. Saved copies are checked chunk by chunk and removed on sync if the signed record changes or is deleted. Playback positions are stored locally. Editors can save missing durations and keyed file fingerprints in the signed video metadata. The storage menu can verify the online archive by transferring all media again. The worker streams bounded plaintext blocks from the unlocked page, which authenticates full 34-KiB chunks before returning a requested sub-range. The page must remain open during playback/download. Clear offline data through the footer.
- Uploads encrypt incrementally in a worker and send bounded packets. Transient network/server failures and interrupted or truncated packet acknowledgements retry the same encrypted bytes up to two times; to resume after interruption, select the same files in the same browser and account while the temporary upload still exists. IndexedDB retains an authenticated checkpoint with wrapped file keys. Signed metadata stores a keyed file fingerprint and, when available, duration in seconds. Existing videos without a fingerprint cannot be detected as duplicates. Browser-console diagnostics identify the failure phase, standard error name, file kind, packet offset and available HTTP status, without logging filenames, file contents, keys, response bodies or exception messages. Worker exceptions retain their original name/message as a local error cause. File replacement and multiple metadata edits are separate operations; partial changes can remain on failure, as on the backend.
- Invitations and resets use random temporary passwords in base64url JSON fragments `{type, username, password}`. Fragments are scrubbed immediately and the UI requires a password change; that requirement is not server-enforced. Treat copied links as credentials.
- Passwords require 12+ characters and at least three character categories. Pwned Passwords receives only the five-hex SHA-1 prefix with padding; a hit is rejected and an outage yields a warning. SHA-1 is not used for key derivation.
- Argon2id uses `argon2-browser`'s bundled WASM (v19, 19456 KiB, two passes, one lane, 32 bytes), matching the CLI. Web Crypto provides AES-KW, AES-GCM and HMAC-SHA-256. See the root security architecture for the binary format and trust boundaries.
- MediaInfo runs locally. Container, codec, profile, level, bit-depth, chroma and audio warnings provide an estimate, not a universal browser-support guarantee. HandBrake recommendations are shown when appropriate.

A changed bootstrap configuration can be loaded using “Refresh display settings”; otherwise the existing local bootstrap cache is retained. If the instance salt has deliberately been replaced, clear this origin's site data before signing in.

## Completing older videos

Open **Storage and integrity** as an editor. Select missing durations, fingerprints or both, then choose **Fill missing information**. Alternatively, select the same options before a full integrity check. With neither option selected the integrity check is read-only.

The confirmation shows the estimated encrypted video traffic based on file sizes from the server. A fingerprint requires one full pass over the video. Duration analysis reuses verified data from the start of the video and caches encrypted chunks for the current analysis. It may fetch up to 32 MiB extra per video. Before exceeding that limit, the app shows the remaining download size and asks whether to download the rest. Declining skips that duration and continues the archive check. If MediaInfo cannot determine the duration, any successfully computed fingerprint is still saved. Thumbnails, comments and metadata add traffic during a full check.

Keep the dialog open. Each update checks the previous HMAC atomically and skips conflicts. Rerun after interruption to process remaining entries. Sync invalidates offline copies of changed records. No media is uploaded or replaced.
