import { useEffect, useRef, useState } from 'react';
import { offlineManifest, writeOffline, type OfflineManifest } from '../lib/cache';
import { checkVideoFile } from '../lib/offline';
import type { Keys, Video } from '../lib/types';
import { useLanguage } from '../lib/ui';

interface Props {
  video: Video;
  namespace: string;
}

const useSaved = function ({ video, namespace }: Props) {
  const [saved, setSaved] = useState<OfflineManifest>();
  useEffect(() => {
    let active = true;
    const update = function () {
      void offlineManifest(namespace, video)
        .then((value) => {
          if (active) setSaved(value);
        })
        .catch(() => {});
    };

    update();
    window.addEventListener('vault:offline-video', update);
    return () => {
      active = false;
      window.removeEventListener('vault:offline-video', update);
    };
  }, [video.videoId, video.hmac, namespace]);
  return saved?.videoId === video.videoId && saved.version === video.hmac ? saved : undefined;
};

const OfflineBadge = function (props: Props) {
  const { t } = useLanguage();
  return useSaved(props) ? <small className="offline-badge">{t('Offline verfügbar', 'Available offline')}</small> : null;
};

const OfflineVideo = function ({ video, keys, namespace }: Props & { keys: Keys }) {
  const { t } = useLanguage();
  const saved = useSaved({ video, namespace });
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), [video.videoId, video.hmac, namespace]);

  const toggle = async function () {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setError('');
    try {
      if (saved) {
        await writeOffline(namespace, saved, 'remove');
      } else {
        setProgress(0);
        await checkVideoFile(video, keys, controller.signal, setProgress, {
          namespace,
          approve: (size) => {
            const mb = Math.ceil(size / 1e6);
            return confirm(
              t(
                `Verschlüsselte Kopie in diesem Browser speichern? Benötigter Speicher: ca. ${mb} MB. Bleibt nach dem Abmelden gespeichert. Der Browser kann sie bei Platzmangel löschen.`,
                `Save an encrypted copy in this browser? Requires about ${mb} MB. It remains after sign-out. The browser may remove it if space is low.`
              )
            );
          }
        });
      }
      window.dispatchEvent(new Event('vault:offline-video'));
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof DOMException && reason.name === 'QuotaExceededError' ? t('Nicht genügend Browserspeicher.', 'Not enough browser storage.') : t('Offline-Kopie konnte nicht aktualisiert werden.', 'Could not update the offline copy.')
        );
    } finally {
      active.current = null;
      setProgress(undefined);
    }
  };

  return (
    <>
      {progress !== undefined ? (
        <div className="actions">
          <progress value={progress} max={1} aria-label={t('Offline speichern', 'Saving offline')} />
          <span role="status">{Math.floor(progress * 100)} %</span>
          <button onClick={() => active.current?.abort()}>{t('Abbrechen', 'Cancel')}</button>
        </div>
      ) : (
        <button onClick={() => void toggle()}>{saved ? t('Offline-Kopie entfernen', 'Remove offline copy') : t('Für Offline-Wiedergabe speichern', 'Save for offline playback')}</button>
      )}
      {error && <span role="alert">{error}</span>}
    </>
  );
};

export { OfflineVideo, OfflineBadge };
