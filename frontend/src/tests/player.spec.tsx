import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { chapters, clock, parseVideoLink, timestamps, videoLink } from '../lib/videoLinks';
import { WatchRoom } from '../components/WatchRoom';
import { Timecodes } from '../components/Timecodes';
import { usePlayback } from '../components/usePlayback';
import { get, put } from '../lib/cache';
import { json } from '../lib/api';

vi.mock('../lib/api', () => ({ json: vi.fn() }));

const roomId = '971bc208-9250-4dd7-8abc-05841591a802';

test('copies only the link target and accepts well-formed timestamps and room IDs', () => {
  const link = new URL(videoLink({ videoId: 'v-1', startAt: 123.9, roomId }));
  expect(link.search).toBe('');
  expect(parseVideoLink(link.hash)).toEqual({ videoId: 'v-1', startAt: 123, roomId });
  expect(parseVideoLink('#/video/v-1')).toEqual({ videoId: 'v-1' });
  for (const hash of ['#/video/v?t=-10', '#/video/v?t=1.5', '#/video/v?room=abc', '#/video/../settings', '#invite']) {
    expect(parseVideoLink(hash)).toBeNull();
  }
});

test('chapters are sorted and limited to the video. Only valid timecodes become seek buttons', () => {
  expect(clock(3605.8)).toBe('01:00:05');
  expect(chapters('1:02:03 Finale\n00:03 – Start\n1:03:00 Past end', 3780)).toEqual([
    [3, 'Start'],
    [3723, 'Finale']
  ]);
  expect(timestamps('1:60 90:70 0:80:01')).toEqual([]);
  const seek = vi.fn();
  render(<Timecodes text="Watch 0:30 or 01:00" duration={60} seek={seek} />);
  expect(screen.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: '0:30' }));
  expect(seek).toHaveBeenCalledWith(30);
});

test('local playback restores an account-specific position, saves on pause and clears it on completion', async () => {
  const player = document.createElement('video');
  Object.defineProperty(player, 'duration', { value: 100 });
  const key = 'me:position:v';
  await put(key, { duration: 100, position: 15 });
  const { result } = renderHook(() => usePlayback({ videoId: 'v', namespace: 'me:' }));
  act(() => result.current.setPlayer(player));
  fireEvent.loadedMetadata(player);
  await waitFor(() => expect(player.currentTime).toBe(15));
  act(() => result.current.seek(32));
  fireEvent.pause(player);
  await waitFor(async () => expect(await get(key)).toEqual({ position: 32, duration: 100 }));
  player.currentTime = 100;
  fireEvent.ended(player);
  await waitFor(async () => expect(await get(key)).toEqual({ position: 0, duration: 100 }));
});

test('a timestamp link takes precedence over saved positions', async () => {
  const player = document.createElement('video');
  Object.defineProperty(player, 'duration', { value: 100 });
  await put('user:position:v', { duration: 100, position: 15 });
  const { result } = renderHook(() => usePlayback({ videoId: 'v', namespace: 'user:', startAt: 26 }));
  act(() => result.current.setPlayer(player));
  fireEvent.loadedMetadata(player);
  expect(player.currentTime).toBe(26);
  expect(result.current.resume).toBe(0);
});

test('party links require confirmation before sending data and leaving ends participation', async () => {
  const player = document.createElement('video');
  Object.defineProperty(player, 'duration', { value: 100 });
  player.pause = vi.fn();
  const copy = vi.fn();
  const initial = { position: 10, playing: false, revision: 1, members: ['Alex'], roomId };
  vi.mocked(json)
    .mockResolvedValueOnce(initial)
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValue({ ...initial, revision: 2 });
  render(<WatchRoom videoId="v" roomId={roomId} player={player} copy={copy} />);
  expect(json).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Kinoabend beitreten' }));
  expect(await screen.findByText('Alex')).toBeVisible();
  expect(json).toHaveBeenCalledWith('/api/room', { videoId: 'v', roomId, clientId: expect.any(String) });
  expect(player.currentTime).toBe(10);
  fireEvent.click(screen.getByRole('button', { name: 'Raumlink kopieren' }));
  expect(copy).toHaveBeenCalledWith(videoLink({ roomId, videoId: 'v' }));
  player.currentTime = 16;
  fireEvent.seeked(player);
  expect(json).toHaveBeenCalledWith(
    '/api/room',
    expect.objectContaining({ playback: { position: 16, playing: false } })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Verlassen' }));
  expect(json).toHaveBeenLastCalledWith('/api/room', expect.objectContaining({ roomId, leave: true }));
});
