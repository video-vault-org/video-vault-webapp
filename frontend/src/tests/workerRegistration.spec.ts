import { expect, test, vi } from 'vitest';
import { registerWorker } from '../lib/workerRegistration';

test('reports waiting updates without forcing their activation', async () => {
  const skipWaiting = vi.fn();
  const event = vi.fn();
  const registration = { active: {}, waiting: { postMessage: skipWaiting }, addEventListener: vi.fn() };
  vi.stubGlobal('navigator', { serviceWorker: { register: vi.fn().mockResolvedValue(registration) } });
  window.addEventListener('vault:worker-update', event);
  try {
    expect(await registerWorker()).toBe(registration);
    expect(navigator.serviceWorker.register).toHaveBeenCalledWith('/sw.js', { updateViaCache: 'none' });
    expect(event).toHaveBeenCalledOnce();
    expect(skipWaiting).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('vault:worker-update', event);
  }
});

test('detects updates that finish installing after registration', async () => {
  const callbacks = new Map<string, () => void>();
  const registration = { active: {}, waiting: null as unknown, installing: { addEventListener: vi.fn((type, listener) => callbacks.set(type, listener)) }, addEventListener: vi.fn((type, listener) => callbacks.set(type, listener)) };
  vi.stubGlobal('navigator', { serviceWorker: { register: vi.fn().mockResolvedValue(registration) } });
  const event = vi.fn();
  window.addEventListener('vault:worker-update', event);
  try {
    await registerWorker();
    expect(event).not.toHaveBeenCalled();
    callbacks.get('updatefound')!();
    registration.waiting = {};
    callbacks.get('statechange')!();
    expect(event).toHaveBeenCalledOnce();
  } finally {
    window.removeEventListener('vault:worker-update', event);
  }
});

test('does not announce an update for the first installation', async () => {
  const registration = { active: null, waiting: {}, addEventListener: vi.fn() };
  vi.stubGlobal('navigator', { serviceWorker: { register: vi.fn().mockResolvedValue(registration) } });
  const event = vi.fn();
  window.addEventListener('vault:worker-update', event);
  try {
    await registerWorker();
    expect(event).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('vault:worker-update', event);
  }
});
