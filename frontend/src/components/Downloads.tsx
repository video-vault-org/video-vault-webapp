import { useSyncExternalStore } from 'react';
import { subscribeDownloads, downloadSnapshot, cancelDownload, dismissDownload } from '../lib/mediaBridge';
import { useLanguage } from '../lib/ui';
import { TransferStatus } from './TransferStatus';

/** Shows transfer status for the open video view. Disk completion belongs to the browser. */
const Downloads = function ({ mediaId }: { mediaId: string }) {
  const items = useSyncExternalStore(subscribeDownloads, downloadSnapshot);
  const { t } = useLanguage();
  if (!mediaId) return null;
  return (
    <>
      {items
        .filter((item) => item.mediaId === mediaId)
        .map((item) => (
          <section className="notice" aria-label={t('Video-Download', 'Video download')} key={item.id}>
            <strong>{item.title}</strong>
            {(item.status === 'starting' || item.status === 'streaming') && <TransferStatus {...item} />}
            <p role={item.status === 'error' ? 'alert' : 'status'}>
              {item.status === 'starting'
                ? t('Download wird gestartet …', 'Starting download …')
                : item.status === 'streaming'
                  ? `${t('Download:', 'Download:')} ${Math.floor((item.received / item.total) * 100)}%`
                  : item.status === 'complete'
                    ? t(
                        'Alle Daten an den Browser übertragen. Prüfe den Abschluss im Downloadbereich des Browsers.',
                        'All data transferred to the browser. Check completion in your browser’s downloads.'
                      )
                    : item.status === 'cancelled'
                      ? item.reason === 'replaced'
                        ? t(
                            'Download durch Öffnen einer neuen Videoansicht abgebrochen. Eine gespeicherte Teildatei bitte löschen.',
                            'Download cancelled because another video view was opened. Please delete any saved partial file.'
                          )
                        : t(
                            'Download abgebrochen. Eine gespeicherte Teildatei bitte löschen.',
                            'Download cancelled. Please delete any saved partial file.'
                          )
                      : t(
                          'Download fehlgeschlagen. Eine gespeicherte Datei kann unvollständig sein. Bitte erneut herunterladen.',
                          'Download failed. Any saved file may be incomplete. Please download it again.'
                        )}
            </p>
            {(item.status === 'complete' || item.status === 'error' || item.status === 'cancelled') && (
              <button onClick={() => dismissDownload(item.id)}>{t('Hinweis schließen', 'Dismiss notice')}</button>
            )}
            {(item.status === 'starting' || item.status === 'streaming') && (
              <button onClick={() => cancelDownload(item.id)}>{t('Download abbrechen', 'Cancel download')}</button>
            )}
          </section>
        ))}
    </>
  );
};

export { Downloads };
