import { beforeEach, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { VideoOverlay } from '../components/VideoOverlay';
import { videoViewOpen } from '../lib/mediaActivity';
import { mediaUrl, startDownload, type DownloadState } from '../lib/mediaBridge';
import { LanguageProvider } from '../lib/ui';
import type { Keys, User } from '../lib/types';
import { config, video } from './fixtures';

let downloads: DownloadState[] = [];

vi.mock('../lib/mediaBridge', () => ({
  mediaUrl: vi.fn(),
  startDownload: vi.fn(),
  cancelDownload: vi.fn(),
  dismissDownload: vi.fn(),
  subscribeDownloads: () => () => {},
  downloadSnapshot: () => downloads
}));

beforeEach(() => {
  downloads = [];
  vi.mocked(mediaUrl).mockResolvedValue({ url: '/__media/current/v1/owner', dispose: vi.fn() });
});

test.each(['streaming', 'error'] as const)('shows download %s inside the open video dialog and hides other videos’ statuses', async (status) => {
  downloads = [
    { id: 'active', mediaId: 'current', title: video.plainTitle, received: 25, total: 100, status },
    { id: 'old', mediaId: 'previous', title: 'Another video', received: 100, total: 100, status: 'complete' }
  ];
  render(
    <LanguageProvider>
      <VideoOverlay video={video} config={config} keys={{} as Keys} user={{} as User} close={vi.fn()} edit={vi.fn()} removed={vi.fn()} />
    </LanguageProvider>
  );
  const dialog = screen.getByRole('dialog', { name: video.plainTitle });
  const notice = await within(dialog).findByRole('region', { name: 'Video-Download' });
  expect(notice).toBeVisible();
  expect(within(notice).getByRole(status === 'error' ? 'alert' : 'status')).toHaveTextContent(status === 'error' ? 'Download fehlgeschlagen.' : 'Download: 25%');
  expect(screen.getAllByRole('region', { name: 'Video-Download' })).toEqual([notice]);
  expect(screen.queryByText('Another video')).not.toBeInTheDocument();
});

test('shows an asynchronous download authorization failure inside the video dialog', async () => {
  vi.mocked(startDownload).mockRejectedValueOnce(new Error('Unauthorized'));
  render(
    <LanguageProvider>
      <VideoOverlay video={video} config={config} keys={{} as Keys} user={{} as User} close={vi.fn()} edit={vi.fn()} removed={vi.fn()} />
    </LanguageProvider>
  );
  fireEvent.click(await screen.findByRole('link', { name: 'Herunterladen' }));
  expect(await screen.findByText('Download konnte nicht gestartet werden.')).toBeVisible();
  expect(startDownload).toHaveBeenCalledWith('/__media/current/v1/owner');
});

test('holds the shared update lock during player setup and pauses until the view unmounts', async () => {
  let held: Promise<void> | undefined;
  const request = vi.fn((_name, _options, callback) => {
    held = callback();
    return held;
  });
  const original = Object.getOwnPropertyDescriptor(navigator, 'locks');
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });
  try {
    const view = render(
      <LanguageProvider>
        <VideoOverlay video={video} config={config} keys={{} as Keys} user={{} as User} close={vi.fn()} edit={vi.fn()} removed={vi.fn()} />
      </LanguageProvider>
    );
    expect(request).toHaveBeenCalledWith('vault:downloads', { mode: 'shared' }, expect.any(Function));
    expect(videoViewOpen()).toBe(true);
    const released = vi.fn();
    void held!.then(released);
    await screen.findByRole('link', { name: 'Herunterladen' });
    const player = view.container.querySelector('video')!;
    fireEvent.play(player);
    fireEvent.pause(player);
    fireEvent.ended(player);
    await Promise.resolve();
    expect(released).not.toHaveBeenCalled();
    view.unmount();
    await held;
    expect(released).toHaveBeenCalledOnce();
    expect(videoViewOpen()).toBe(false);
  } finally {
    if (original) Object.defineProperty(navigator, 'locks', original);
    else Reflect.deleteProperty(navigator, 'locks');
  }
});
