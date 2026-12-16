import { useEffect, useState, useRef } from 'react';
import { get, saveThumbnail } from '../lib/cache';
import { request } from '../lib/api';
import { decrypt } from '../lib/crypto';
import type { Keys, Video } from '../lib/types';
import { useLanguage } from '../lib/ui';
import './thumbnail.css';

const pending = new Set<() => void>();
let running = 0;

/** Share a four-request budget across the visible grid and discard work that scrolled out of view. */
const enqueue = function (load: () => Promise<void>) {
  const start = function () {
    running++;
    void load().finally(() => {
      running--;
      const next = pending.values().next().value;
      if (next && pending.delete(next)) next();
    });
  };

  if (running < 4) start();
  else pending.add(start);
  return () => pending.delete(start);
};

const Thumbnail = function ({ video, keys, namespace }: { video: Video; keys: Keys; namespace: string }) {
  const [src, setSrc] = useState(''),
    [failed, setFailed] = useState(false),
    { t } = useLanguage();
  const element = useRef<HTMLDivElement>(null),
    [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!('IntersectionObserver' in window)) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '300px' }
    );
    if (element.current) observer.observe(element.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    let url = '';

    const load = async function () {
      const id = `${namespace}thumb:${video.videoId}`,
        cached = await get<{ version: string; bytes: Blob }>(id);
      signal.throwIfAborted();
      let data = cached?.version === video.lastModified ? cached.bytes : undefined;
      if (!data) {
        data = await (await request(`/api/video/thumbnail/${encodeURIComponent(video.videoId)}`, { signal })).blob();
      }
      const plain = await decrypt(data, 'thumbnail', `${video.videoId}.thumbnail`, keys);
      signal.throwIfAborted();
      if (data !== cached?.bytes) await saveThumbnail(namespace, video.videoId, video.lastModified, data).catch(() => {});
      signal.throwIfAborted();
      url = URL.createObjectURL(
        new Blob([plain], {
          type: /^image\/(jpeg|png|webp|avif|gif)$/.test(video.thumbnailMimeType) ? video.thumbnailMimeType : 'application/octet-stream'
        })
      );
      setSrc(url);
    };

    setFailed(false);
    setSrc('');
    const dequeue = enqueue(() =>
      load().catch(() => {
        if (!signal.aborted) setFailed(true);
      })
    );
    return () => {
      dequeue();
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [video.videoId, video.lastModified, keys, namespace, visible]);

  return (
    <div ref={element} className="thumbnail-frame">
      {src ? (
        <img src={src} alt="" loading="lazy" />
      ) : (
        <div className={failed ? 'thumbnail-placeholder' : 'thumbnail-placeholder loading'} aria-label={failed ? t('Vorschaubild nicht verfügbar', 'Thumbnail unavailable') : t('Vorschaubild wird geladen', 'Loading thumbnail')}>
          {failed && <span aria-hidden="true">–</span>}
        </div>
      )}
    </div>
  );
};

export { Thumbnail };
