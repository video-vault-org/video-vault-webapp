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
