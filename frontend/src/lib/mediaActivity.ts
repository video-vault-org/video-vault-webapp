// Retain the lock name used by downloads in already open tabs.
const mediaLock = 'vault:downloads';
let views = 0;

const videoViewOpen = function () {
  return views > 0;
};

/** Keep the update barrier in place even during player setup, pauses and playback errors. */
const holdVideoView = function () {
  views++;
  let release: (() => void) | undefined;
  if (navigator.locks) {
    const closed = new Promise<void>((resolve) => {
      release = resolve;
    });
    void navigator.locks.request(mediaLock, { mode: 'shared' }, () => closed).catch(() => {
      console.warn('Could not hold the service worker update lock for the video view.');
    });
  }
  return () => {
    views--;
    release?.();
  };
};

export { mediaLock, holdVideoView, videoViewOpen };
