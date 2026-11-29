import { useEffect, useSyncExternalStore } from 'react';
import { dismissDownload, downloadSnapshot, subscribeDownloads } from '../lib/mediaBridge';
import { useLanguage } from '../lib/ui';

/** Briefly explains a download cancelled by leaving its video view. */
const DownloadCancellationToast = function () {
  const items = useSyncExternalStore(subscribeDownloads, downloadSnapshot);
  const id = items.find((item) => item.status === 'cancelled' && item.reason === 'overlay-closed')?.id;
  const { t } = useLanguage();

  useEffect(() => {
    if (!id) return;
    const timer = setTimeout(() => dismissDownload(id), 8000);
    return () => clearTimeout(timer);
  }, [id]);

  if (!id) return null;
  return (
    <aside className="notice download-toast" role="status" aria-label={t('Download abgebrochen', 'Download cancelled')} aria-atomic="true">
      <p>{t('Download wegen Verlassen der Videoansicht abgebrochen. Eine gespeicherte Teildatei bitte löschen.', 'Download cancelled because you left the video view. Please delete any saved partial file.')}</p>
      <button onClick={() => dismissDownload(id)}>{t('Hinweis schließen', 'Dismiss notice')}</button>
    </aside>
  );
};

export { DownloadCancellationToast };
