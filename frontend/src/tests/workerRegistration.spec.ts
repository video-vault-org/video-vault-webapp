import { afterEach, expect, test, vi } from 'vitest';
import { holdVideoView } from '../lib/mediaActivity';
import { registerWorker, updateDeferred } from '../lib/workerRegistration';

const setup = function () {
  vi.useFakeTimers();
  const waiting = { postMessage: vi.fn() };
  const registration = Object.assign(new EventTarget(), {
    active: {} as object | null,
    waiting: waiting as object | null,
    installing: new EventTarget()
  });
  const serviceWorker = Object.assign(new EventTarget(), { register: vi.fn().mockResolvedValue(registration) });
  vi.stubGlobal('navigator', { serviceWorker });
  return { registration, serviceWorker, waiting };
};

afterEach(() => {
  vi.useRealTimers();
});

test('requests activation silently and only displays a notice while media activity blocks the waiting worker', async () => {
  const { registration, serviceWorker, waiting } = setup();
  expect(await registerWorker()).toBe(registration);
  expect(serviceWorker.register).toHaveBeenCalledWith('/sw.js', { updateViaCache: 'none' });
  expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'vault:try-update' });
  expect(updateDeferred()).toBe(false);
  const event = Object.assign(new Event('message'), { data: { type: 'vault:update-deferred' }, source: waiting });
  serviceWorker.dispatchEvent(event);
  expect(updateDeferred()).toBe(true);
  await vi.advanceTimersByTimeAsync(2500);
  expect(waiting.postMessage).toHaveBeenCalledTimes(2);
  registration.waiting = null;
  serviceWorker.dispatchEvent(new Event('controllerchange'));
  serviceWorker.dispatchEvent(event);
  expect(updateDeferred()).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test.each([true, false])('tracks installation even if it started before registration resolved (%s)', async (started) => {
  const { registration, waiting } = setup();
  registration.waiting = null;
  await registerWorker();
  expect(waiting.postMessage).not.toHaveBeenCalled();
  if (!started) {
    registration.installing = new EventTarget();
    registration.dispatchEvent(new Event('updatefound'));
  }
  registration.waiting = waiting;
  registration.installing.dispatchEvent(new Event('statechange'));
  expect(waiting.postMessage).toHaveBeenCalledOnce();
});

test('does not request activation for the first installation', async () => {
  const { registration, waiting } = setup();
  registration.active = null;
  await registerWorker();
  expect(waiting.postMessage).not.toHaveBeenCalled();
});

test('reports open views without Web Locks until the last view is closed', async () => {
  const { serviceWorker, registration } = setup();
  registration.waiting = null;
  await registerWorker();
  const postMessage = vi.fn();
  const query = Object.assign(new Event('message'), { data: { type: 'vault:video-view' }, ports: [{ postMessage }] });
  const first = holdVideoView();
  const second = holdVideoView();
  first();
  serviceWorker.dispatchEvent(query);
  expect(postMessage).toHaveBeenLastCalledWith(true);
  second();
  serviceWorker.dispatchEvent(query);
  expect(postMessage).toHaveBeenLastCalledWith(false);
});
