import { expect, test } from '@playwright/test';

test('plays an explicitly saved video after offline reload and removes its encrypted copy', async ({ context, page }) => {
  await page.goto('/');
  await page.getByLabel('Benutzername', { exact: true }).fill('reader');
  await page.getByLabel('Passwort', { exact: true }).fill('VaultTesting123!');
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Ein Sommer am See', exact: true })).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  const open = page.getByRole('button', { name: 'Mehr Details', exact: true }).first();
  const remove = page.getByRole('button', { name: 'Offline-Kopie entfernen', exact: true });
  const save = page.getByRole('button', { name: 'Für Offline-Wiedergabe speichern', exact: true });
  await open.click();

  page.once('dialog', (dialog) => dialog.accept());

  await save.click();
  await expect(remove).toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await page.getByLabel('Passwort', { exact: true }).fill('VaultTesting123!');
  await page.getByRole('button', { name: 'Entsperren', exact: true }).click();
  await expect(page.getByText('Offline-Katalog', { exact: true })).toBeVisible();
  await open.click();
  await expect.poll(() => page.locator('video').evaluate((v) => (v as HTMLVideoElement).duration)).toBeGreaterThan(0);
  await remove.click();
  await expect(save).toBeVisible();
});
