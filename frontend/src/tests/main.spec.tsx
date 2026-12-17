import { beforeEach, afterEach, expect, test, vi } from 'vitest';

vi.mock('react-dom/client', () => ({ createRoot: vi.fn(() => ({ render: vi.fn() })) }));

vi.mock('../App', () => ({ default: () => null }));

let registration: { active: null; waiting: null; addEventListener: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.resetModules();
  registration = { active: null, waiting: null, addEventListener: vi.fn() };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubEnv('PROD', true);
  vi.stubGlobal('location', new URL('http://localhost:3210/'));
  vi.stubGlobal('isSecureContext', true);
  document.body.innerHTML = '<div id="root"></div>';
});

afterEach(() => {
  vi.unstubAllEnvs();
});

test('registers a classic worker on HTTP localhost without requiring module-worker support', async () => {
  const register = vi.fn().mockResolvedValue(registration);
  vi.stubGlobal('navigator', { serviceWorker: { register, addEventListener: vi.fn() } });
  await import('../main');
  expect(register).toHaveBeenCalledExactlyOnceWith('/sw.js', { updateViaCache: 'none' });
  expect(location.protocol).toBe('http:');
  await vi.waitFor(() => expect(registration.addEventListener).toHaveBeenCalledWith('updatefound', expect.any(Function)));
  expect(console.error).not.toHaveBeenCalled();
});

test('reports the original registration error in the console and signals the UI', async () => {
  const error = new Error('Registration rejected');
  vi.stubGlobal('navigator', { serviceWorker: { register: vi.fn().mockRejectedValue(error) } });
  const log = vi.mocked(console.error);
  const warning = vi.fn();
  window.addEventListener('vault:worker-error', warning, { once: true });
  await import('../main');
  await vi.waitFor(() => expect(log).toHaveBeenCalledExactlyOnceWith('Service worker registration failed:', error));
  expect(warning).toHaveBeenCalledOnce();
});

test('does not register a production worker in the development server', async () => {
  vi.stubEnv('PROD', false);
  const register = vi.fn();
  vi.stubGlobal('navigator', { serviceWorker: { register, addEventListener: vi.fn() } });
  await import('../main');
  expect(register).not.toHaveBeenCalled();
  expect(console.error).not.toHaveBeenCalled();
});

test('applies the saved theme before rendering the application', async () => {
  localStorage.setItem('videovault.theme', 'dark');
  vi.stubGlobal('navigator', { serviceWorker: { register: vi.fn().mockResolvedValue(registration), addEventListener: vi.fn() } });
  const { createRoot } = await import('react-dom/client');
  vi.mocked(createRoot).mockImplementationOnce(() => {
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    return { render: vi.fn() } as unknown as ReturnType<typeof createRoot>;
  });
  await import('../main');
  await vi.waitFor(() => expect(registration.addEventListener).toHaveBeenCalledWith('updatefound', expect.any(Function)));
  expect(console.error).not.toHaveBeenCalled();
});
