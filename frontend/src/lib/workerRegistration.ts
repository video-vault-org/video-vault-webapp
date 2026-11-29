/** Let the browser coordinate updates across all tabs; never replace a worker serving an open app. */
const registerWorker = async function () {
  const registration = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
  const notify = function () {
    if (registration.waiting && registration.active) window.dispatchEvent(new Event('vault:worker-update'));
  };
  notify();
  registration.addEventListener('updatefound', () => {
    registration.installing?.addEventListener('statechange', notify);
  });
  return registration;
};

export { registerWorker };
