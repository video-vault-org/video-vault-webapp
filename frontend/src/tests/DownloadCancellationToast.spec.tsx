import { beforeEach, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { DownloadCancellationToast } from '../components/DownloadCancellationToast';
import { dismissDownload, type DownloadState } from '../lib/mediaBridge';
import { LanguageProvider } from '../lib/ui';

let items: DownloadState[] = [];
const listeners = new Set<() => void>();

vi.mock('../lib/mediaBridge', () => ({
  dismissDownload: vi.fn(),
  downloadSnapshot: () => items,
  subscribeDownloads: (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
}));

const publish = function (next: DownloadState[]) {
  items = next;
  for (const listener of listeners) listener();
};

const cancelled: DownloadState = { id: 'job', mediaId: 'media', title: 'Private video', received: 25, total: 100, status: 'cancelled', reason: 'overlay-closed' };

beforeEach(() => {
  items = [];
  vi.mocked(dismissDownload).mockClear();
  vi.mocked(dismissDownload).mockImplementation((id) => publish(items.filter((item) => item.id !== id)));
});

test.each(['de', 'en'])('announces leaving the video view in %s and allows dismissal', (language) => {
  localStorage.setItem('videovault.language', language);
  render(<LanguageProvider><DownloadCancellationToast /></LanguageProvider>);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  act(() => publish([cancelled]));
  const notice = screen.getByRole('status', { name: language === 'de' ? 'Download abgebrochen' : 'Download cancelled' });
  expect(notice).toHaveTextContent(language === 'de' ? 'Download wegen Verlassen der Videoansicht abgebrochen.' : 'Download cancelled because you left the video view.');
  expect(notice).not.toHaveTextContent('Private video');
  fireEvent.click(screen.getByRole('button', { name: language === 'de' ? 'Hinweis schließen' : 'Dismiss notice' }));
  expect(dismissDownload).toHaveBeenCalledWith('job');
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('automatically dismisses the notice after eight seconds and clears its timer', () => {
  vi.useFakeTimers();
  items = [cancelled];
  const view = render(<LanguageProvider><DownloadCancellationToast /></LanguageProvider>);
  try {
    act(() => vi.advanceTimersByTime(7999));
    expect(screen.getByRole('status')).toBeVisible();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    view.unmount();
    vi.useRealTimers();
  }
});

test.each([
  { status: 'starting' },
  { status: 'streaming' },
  { status: 'complete' },
  { status: 'error' },
  { status: 'cancelled', reason: 'user' },
  { status: 'cancelled', reason: 'replaced' }
] as const)('does not duplicate other download messages outside the overlay (%j)', (state) => {
  items = [{ ...cancelled, reason: undefined, ...state }];
  render(<LanguageProvider><DownloadCancellationToast /></LanguageProvider>);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(dismissDownload).not.toHaveBeenCalled();
});
