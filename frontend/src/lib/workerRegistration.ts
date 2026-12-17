import { videoViewOpen } from './mediaActivity';

let deferred = false;

const updateDeferred = function () {
  return deferred;
};

const showNotice = function (value: boolean) {
  if (deferred === value) return;
  deferred = value;
  window.dispatchEvent(new Event('vault:worker-update'));
};

/** Only poll while an installed update is waiting. The worker checks video views and downloads across the entire registration. */
const registerWorker = async function () {
  const registration = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let observed: ServiceWorker | null = null;

  const check = function () {
    clearTimeout(timer);
    const waiting = registration.waiting;
    if (!waiting || !registration.active) {
      showNotice(false);
      return;
    }
    timer = setTimeout(check, 2500);
    waiting.postMessage({ type: 'vault:try-update' });
  };

  const observe = function () {
    const installing = registration.installing;
    if (installing && observed !== installing) {
      observed = installing;
      installing.addEventListener('statechange', check);
    }
    check();
  };

  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type === 'vault:video-view') {
      event.ports[0]?.postMessage(videoViewOpen());
      return;
    }
    if (event.data?.type === 'vault:update-deferred' && event.source && event.source === registration.waiting)
      showNotice(true);
  });

  navigator.serviceWorker.addEventListener('controllerchange', check);

  registration.addEventListener('updatefound', observe);

  observe();
  return registration;
};

export { registerWorker, updateDeferred };
