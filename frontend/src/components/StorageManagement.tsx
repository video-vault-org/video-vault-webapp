import { useEffect, useRef, useState } from 'react';
import { storageSummary, writeOffline, type OfflineManifest } from '../lib/cache';
import { checkArchive } from '../lib/offline';
import type { Keys, PlainVideo } from '../lib/types';
import { Dialog, useLanguage } from '../lib/ui';

interface Props {
  videos: PlainVideo[];
  keys: Keys;
  namespace: string;
  close: () => void;
}

const StorageManagement = function ({ videos, keys, namespace, close }: Props) {
  const { t, language } = useLanguage();
  const [summary, setSummary] = useState<Awaited<ReturnType<typeof storageSummary>>>();
  const [progress, setProgress] = useState<number>();
  const [issues, setIssues] = useState<{ id: string; part: string }[]>([]);
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const title = (id: string) => videos.find((v) => v.videoId === id)?.plainTitle ?? id;
  const format = (bytes: number) =>
    new Intl.NumberFormat(language === 'de' ? 'de-DE' : 'en-GB', {
      maximumFractionDigits: 2,
      style: 'unit',
      unit: bytes >= 1e6 ? 'megabyte' : 'kilobyte'
    }).format(bytes / (bytes >= 1e6 ? 1e6 : 1e3));

  useEffect(() => {
    void storageSummary(namespace)
      .then(setSummary)
      .catch(() => setError(t('Speicherdaten nicht verfügbar.', 'Storage information unavailable.')));
    return () => active.current?.abort();
  }, [namespace]);

  const remove = async function (item: OfflineManifest) {
    setError('');
    try {
      await writeOffline(namespace, item, 'remove');
      window.dispatchEvent(new Event('vault:offline-video'));
      setSummary(await storageSummary(namespace));
    } catch {
      setError(t('Entfernen fehlgeschlagen.', 'Removal failed.'));
    }
  };

  const inspect = async function () {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setProgress(0);
    setResult('');
    setIssues([]);
    setError('');
    try {
      const parts = {
        metadata: t('Metadaten', 'Metadata'),
        comments: t('Kommentare', 'Comments'),
        thumbnail: t('Vorschaubild', 'Thumbnail'),
        video: 'Video'
      };
      const count = await checkArchive(keys, controller.signal, setProgress, (id, part) => {
        setIssues((prior) => [...prior, { id, part: parts[part] }]);
      });
      setResult(t(`Prüfung abgeschlossen. Untersuchte Einträge: ${count}.`, `Check complete. Entries examined: ${count}.`));
    } catch {
      if (controller.signal.aborted) setResult(t('Prüfung abgebrochen.', 'Check cancelled.'));
      else setError(t('Archiv nicht erreichbar.', 'Archive unavailable.'));
    } finally {
      active.current = null;
      setProgress(undefined);
    }
  };

  return (
    <Dialog title={t('Speicher und Integrität', 'Storage and integrity')} close={close}>
      <h3>{t('Offline-Daten dieses Kontos', 'Offline data for this account')}</h3>
      <p className="muted">{t('Geschätzte Datenmenge in diesem Browser, ohne App und Datenbankverwaltung.', 'Estimated data in this browser, excluding app files and database overhead.')}</p>
      {summary && (
        <>
          <dl className="details">
            <div>
              <dt>{t('Katalog', 'Catalog')}</dt>
              <dd>{format(summary.catalog)}</dd>
            </div>
            <div>
              <dt>{t('Vorschaubilder', 'Thumbnails')}</dt>
              <dd>{format(summary.thumbnails)}</dd>
            </div>
            <div>
              <dt>{t('Offline-Videos', 'Offline videos')}</dt>
              <dd>{format(summary.videos.reduce((sum, item) => sum + item.size, 0))}</dd>
            </div>
          </dl>
          {summary.videos.map((item) => (
            <div key={item.id} className="actions">
              <strong>{title(item.videoId)}</strong> {format(item.size)}
              <button onClick={() => void remove(item)}>{t('Offline-Kopie entfernen', 'Remove offline copy')}</button>
            </div>
          ))}
        </>
      )}
      <h3>{t('Archiv auf dem Server prüfen', 'Check the archive on the server')}</h3>
      <p>
        {t(
          'Lädt alle verfügbaren Videos, Vorschaubilder und Kommentare vollständig zur lokalen Prüfung. Das kann viel Zeit und Datenvolumen kosten. Dieses Fenster geöffnet lassen.',
          'Downloads all available videos, thumbnails and comments for local verification. This can take time and use significant bandwidth. Keep this window open.'
        )}
      </p>
      <p className="muted">
        {t(
          'Prüft die Echtheit der verschlüsselten Daten und Metadaten. Fehlende Einträge, ältere gültige Versionen und Löschmarkierungen lassen sich so nicht erkennen oder bestätigen.',
          'Checks encrypted data and metadata for authenticity. This cannot detect missing entries or older valid versions, or verify deletion markers.'
        )}
      </p>
      {progress !== undefined ? (
        <div className="actions">
          <progress value={progress} max={1} aria-label={t('Prüffortschritt', 'Check progress')} />
          <span role="status">{Math.floor(progress * 100)} %</span>
          <button onClick={() => active.current?.abort()}>{t('Abbrechen', 'Cancel')}</button>
        </div>
      ) : (
        <button onClick={() => void inspect()}>{t('Integritätsprüfung starten', 'Start integrity check')}</button>
      )}
      {result && <p role="status">{result}</p>}
      {issues.length > 0 && (
        <>
          <p role="alert">
            {t('Prüfung fehlgeschlagen oder Daten nicht erreichbar', 'Verification failed or data unavailable')} ({issues.length})
          </p>
          <ul>
            {issues.map((issue, index) => (
              <li key={index}>
                {title(issue.id)} · {issue.part}
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </Dialog>
  );
};

export { StorageManagement };
