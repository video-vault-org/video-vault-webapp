import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { StorageManagement } from '../components/StorageManagement';
import { checkArchive, planArchive } from '../lib/offline';
import type { Keys } from '../lib/types';
import { LanguageProvider } from '../lib/ui';
import { video } from './fixtures';

vi.mock('../lib/offline', async (original) => ({
  ...(await original<typeof import('../lib/offline')>()),
  planArchive: vi.fn(),
  checkArchive: vi.fn()
}));

test.each(['de', 'en'])('shows title and additional download size before skipping a duration in %s', async (language) => {
  localStorage.setItem('videovault.language', language);
  const de = language === 'de';
  const confirm = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
  vi.stubGlobal('confirm', confirm);
  vi.mocked(planArchive).mockResolvedValue({
    videos: [video], duration: true, fingerprint: false, full: false, bytes: 0, extra: 32 * 1024 ** 2, unknown: 0
  });
  vi.mocked(checkArchive).mockImplementation(async (_keys, _signal, _progress, failed, options) => {
    if (!options?.approveDownload?.(video.videoId, 12500000)) failed(video.videoId, 'skipped');
    return 1;
  });
  render(
    <LanguageProvider>
      <StorageManagement editor synchronize={vi.fn()} videos={[video]} keys={{} as Keys} namespace="test" close={vi.fn()} />
    </LanguageProvider>
  );
  fireEvent.click(screen.getByLabelText(de ? 'Fehlende Videolängen ergänzen' : 'Fill missing durations'));
  fireEvent.click(screen.getByText(de ? 'Ergänzung starten' : 'Fill missing information'));
  expect(await screen.findByText(/Laufzeitanalyse übersprungen|Duration analysis skipped/)).toBeInTheDocument();
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(confirm.mock.calls[0][0]).toContain('32 MiB');
  expect(confirm.mock.calls[1][0]).toContain(video.plainTitle);
  expect(confirm.mock.calls[1][0]).toContain(de ? '12,5 MB' : '12.5 MB');
});
