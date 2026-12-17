import { test, expect, type Page } from '@playwright/test';
import { stat } from 'node:fs/promises';

/** Isolated host for the production worker, with deterministic plaintext production and no account data. */
const host = async function (page: Page, { size = 16 * 1024 ** 2, delay = 50 }: { size?: number; delay?: number } = {}) {
  await page.context().route('**/download-regression', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><iframe name="download" hidden></iframe><a id="download" target="download">Download</a>' }));
  await page.goto('/download-regression');
  await page.evaluate(
    async ({ size, delay }) => {
      const state = { messages: [] as { type: string; status?: string; received?: number }[] };
      Object.assign(window, { downloadProbe: state });
      navigator.serviceWorker.addEventListener('message', async (event) => {
        const message = event.data;
        if (message.type === 'vault:download') {
          state.messages.push(message);
          return;
        }
        if (message.type !== 'vault:range') return;
        if (message.info) {
          event.ports[0].postMessage({ size, mime: 'video/mp4', title: 'Regression' });
          return;
        }
        if (message.from) await new Promise((resolve) => setTimeout(resolve, delay));
        const data = new Uint8Array(message.to - message.from + 1);
        event.ports[0].postMessage({ data }, [data.buffer]);
      });
      await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise<void>((resolve) => navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true }));
      const owner = await new Promise<string>((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = (event) => {
          channel.port1.close();
          resolve(event.data);
        };
        navigator.serviceWorker.controller!.postMessage({ type: 'vault:client' }, [channel.port2]);
      });
      (document.querySelector('a') as HTMLAnchorElement).href = `/__media/probe/video/${owner}?download=probe`;
      window.setInterval(() => navigator.serviceWorker.controller?.postMessage({ type: 'vault:heartbeat' }), 10_000);
    },
    { size, delay }
  );
};

test('a streamed download reports progress and completion with the expected byte count', async ({ page }) => {
  const size = 16 * 1024 ** 2;
  await host(page, { size, delay: 50 });
  const pending = page.waitForEvent('download');
  await page.click('#download');
  const download = await pending;
  expect(await download.failure()).toBeNull();
  expect((await stat((await download.path())!)).size).toBe(size);
  expect(await page.evaluate(() => (window as unknown as { downloadProbe: { messages: { status?: string }[] } }).downloadProbe.messages.at(-1)?.status)).toBe('complete');
  expect(await page.evaluate(() => (window as unknown as { downloadProbe: { messages: { status?: string }[] } }).downloadProbe.messages.map((message) => message.status))).toContain('progress');
});

test('a streamed download survives the Firefox idle window and the extended fetch lifetime', async ({ page }) => {
  test.setTimeout(120_000);
  const size = 18 * 120 * 34 * 1024;
  await host(page, { size, delay: 4000 });
  const pending = page.waitForEvent('download');
  await page.click('#download');
  const download = await pending;
  expect(await download.failure()).toBeNull();
  expect((await stat((await download.path())!)).size).toBe(size);
  expect(await page.evaluate(() => (window as unknown as { downloadProbe: { messages: { status?: string }[] } }).downloadProbe.messages.at(-1)?.status)).toBe('complete');
});

test('a second tab defers the update until a download completes and then activates without closing tabs', async ({ page, context }) => {
  const source = await (await page.request.get('/sw.js')).text();
  await context.route('**/sw.js?regression=next', (route) => route.fulfill({ contentType: 'text/javascript', body: source + '\n// regression update\n' }));
  await host(page, { delay: 3000 });
  const other = await context.newPage();
  await other.goto('/');
  await other.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  const pending = page.waitForEvent('download');
  await page.click('#download');
  const download = await pending;
  await other.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js?regression=next');
  });
  await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.waiting?.state)).toBe('installed');
  await expect(other.getByText('Update verfügbar.', { exact: false })).toBeVisible();
  expect(await download.failure()).toBeNull();
  expect((await stat((await download.path())!)).size).toBe(16 * 1024 ** 2);
  await other.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('?regression=next'));
  await expect(other.getByText('Update verfügbar.', { exact: false })).toHaveCount(0);
  await other.close();
});
