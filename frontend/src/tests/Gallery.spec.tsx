import { act, render, renderHook, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { useFavorites } from '../components/Gallery';
import { PlaybackMarker } from '../components/PlaybackMarker';
import { VideoGrid } from '../components/VideoGrid';
import { put } from '../lib/cache';
import { video } from './fixtures';

test('favorites survive a remount and remain scoped to one account', () => {
  const first = renderHook(() => useFavorites('instance:user:'));
  act(() => first.result.current.toggle('clip'));
  first.unmount();
  const next = renderHook(() => useFavorites('instance:user:'));
  const other = renderHook(() => useFavorites('instance:other:'));
  expect(next.result.current.favorites.has('clip')).toBe(true);
  expect(other.result.current.favorites.size).toBe(0);
  act(() => next.result.current.toggle('clip'));
  expect(next.result.current.favorites.size).toBe(0);
});

test('older videos use the locally observed duration and completed playback clears the progress bar', async () => {
  await put('gallery:position:clip', { duration: 123, position: 15 });
  render(<PlaybackMarker namespace="gallery:" videoId="clip" duration={undefined} />);
  expect(await screen.findByText('02:03')).toBeInTheDocument();
  expect(screen.getByRole('progressbar')).toHaveValue(15);
  act(() => {
    window.dispatchEvent(new CustomEvent('vault:position', { detail: { videoId: 'clip', duration: 123, position: 0 } }));
  });
  expect(screen.queryByRole('progressbar')).toBeNull();
});

test('large catalogs mount only visible rows plus a buffer and can reach the last row', () => {
  const items = Array.from({ length: 1000 }, (_, i) => ({ ...video, videoId: String(i) }));
  let offset = 0;
  let resize = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) {
      resize = callback;
    }

    observe() {}

    disconnect() {}
  });
  vi.stubGlobal('requestAnimationFrame', (measure: () => void) => { measure(); return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('getComputedStyle', () => ({ gridTemplateColumns: '300px 300px', rowGap: '20px' }));
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() =>
    ({ top: -offset, height: 380 }) as DOMRect
  );
  try {
    const { container, unmount } = render(
      <VideoGrid items={items}>{(item) => <article key={item.videoId} className="video-card">{item.videoId}</article>}</VideoGrid>
    );
    expect(container.querySelectorAll('article').length).toBeLessThan(30);
    expect(screen.getByText('0')).toBeInTheDocument();
    offset = 199600;
    act(() => resize());
    expect(screen.queryByText('0')).toBeNull();
    expect(screen.getByText('999')).toBeInTheDocument();
    unmount();
  } finally {
    rect.mockRestore();
    vi.unstubAllGlobals();
  }
});
