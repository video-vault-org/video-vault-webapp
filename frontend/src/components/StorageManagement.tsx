import { useEffect, useRef, useState } from 'react';
import { storageSummary, writeOffline, type OfflineManifest } from '../lib/cache';
import { checkArchive, planArchive, needsFingerprint, needsDuration, type Part } from '../lib/offline';
import type { Keys, PlainVideo } from '../lib/types';
import { Dialog, useLanguage } from '../lib/ui';

interface Props {
  editor: boolean;
  synchronize: () => Promise<void>;
  videos: PlainVideo[];
  keys: Keys;
  namespace: string;
  close: () => void;
}

const StorageManagement = function ({ editor, synchronize, videos, keys, namespace, close }: Props) {
  const { t, language } = useLanguage();
  const [summary, setSummary] = useState<Awaited<ReturnType<typeof storageSummary>>>();
  const [progress, setProgress] = useState<number>();
  const [fingerprint, setFingerprint] = useState(false);
  const [duration, setDuration] = useState(false);
  const [current, setCurrent] = useState<{ id: string; fraction: number }>();
  const missingHashes = videos.filter(needsFingerprint).length;
  const missingLengths = videos.filter(needsDuration).length;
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
  }, [namespace, videos]);

  useEffect(() => () => active.current?.abort(), []);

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

  const inspect = async function (full: boolean) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setProgress(0);
    setResult('');
    setIssues([]);
    setError('');
    let updated = 0;
    try {
      const plan = await planArchive(
        { full, fingerprint: editor && fingerprint, duration: editor && duration },
        controller.signal,
        setProgress
      );
      controller.signal.throwIfAborted();
      if (!plan.videos.length) {
        setResult(t('Keine passenden Videos.', 'No matching videos.'));
        return;
      }
      const details = [
        full
          ? t('Archiv prüfen', 'Check archive')
          : t('Fehlende Videoinformationen ergänzen', 'Fill missing video information'),
        t('Videos insgesamt', 'Total videos') + ' · ' + plan.videos.length,
        t('Vollständige Video-Downloads', 'Full video downloads') + ' · ' + format(plan.bytes),
        plan.extra
          ? t('Zusätzliche Laufzeitanalyse bis zu ', 'Additional duration analysis up to ') + format(plan.extra)
          : '',
        plan.extra && plan.duration
          ? t(
              'Reichen 32 MiB pro Video nicht aus, fragen wir vor dem vollständigen Download nach.',
              'If 32 MiB per video is insufficient, we will ask before downloading the rest.'
            )
          : '',
        plan.unknown ? t('Unbekannte Dateigrößen (zusätzlich): ', 'Unknown file sizes (extra): ') + plan.unknown : '',
        full
          ? t(
              'Hinzu kommen Vorschaubilder, Kommentare und Metadaten.',
              'Thumbnails, comments and metadata add to this total.'
            )
          : t('Hinzu kommen Metadaten.', 'Metadata adds to this total.'),
        plan.fingerprint || plan.duration
          ? t(
              'Ergänzungen werden pro Video gespeichert. Die Synchronisierung entfernt geänderte Offline-Kopien.',
              'Updates are saved per video. Sync removes offline copies of changed videos.'
            )
          : '',
        t('Jetzt starten?', 'Start now?')
      ];
      if (!confirm(details.filter(Boolean).join('\n'))) return;
      const parts: Record<Part, string> = {
        metadata: t('Metadaten', 'Metadata'),
        comments: t('Kommentare', 'Comments'),
        thumbnail: t('Vorschaubild', 'Thumbnail'),
        video: 'Video',
        duration: t('Laufzeit nicht ermittelbar', 'Duration unavailable'),
        skipped: t('Laufzeitanalyse übersprungen', 'Duration analysis skipped'),
        save: t('Speichern fehlgeschlagen', 'Save failed'),
        conflict: t('Zwischenzeitlich geändert', 'Changed during analysis')
      };
      const count = await checkArchive(
        keys,
        controller.signal,
        setProgress,
        (id, part) => {
          setIssues((prior) => [...prior, { id, part: parts[part] }]);
        },
        {
          plan,
          approveDownload: (id, bytes) =>
            confirm(
              t(
                `Die Laufzeit von „${title(id)}“ konnte mit 32 MiB nicht ermittelt werden. Den Rest des Videos zur Analyse herunterladen? Zusätzliches Datenvolumen: ${format(bytes)}. Bei Abbruch wird diese Laufzeit übersprungen.`,
                `32 MiB was not enough to determine the duration of “${title(id)}”. Download the rest for analysis? Additional data: ${format(bytes)}. Cancel to skip this duration.`
              )
            ),
          current: (id, fraction) => setCurrent({ id, fraction }),
          saved: () => {
            updated++;
          }
        }
      );
      setResult(
        t(
          `Abgeschlossen. Untersucht: ${count}. Aktualisiert: ${updated}.`,
          `Finished. Examined: ${count}. Updated: ${updated}.`
        )
      );
    } catch {
      if (controller.signal.aborted)
        setResult(t(`Abgebrochen. Aktualisiert: ${updated}.`, `Cancelled. Updated: ${updated}.`));
      else setError(t('Archiv nicht erreichbar.', 'Archive unavailable.'));
    } finally {
      if (updated) await synchronize();
      active.current = null;
      setProgress(undefined);
      setCurrent(undefined);
    }
  };

  return (
    <Dialog title={t('Speicher und Integrität', 'Storage and integrity')} close={close}>
      <h3>{t('Offline-Daten dieses Kontos', 'Offline data for this account')}</h3>
      <p className="muted">
        {t(
          'Geschätzte Datenmenge in diesem Browser, ohne App und Datenbankverwaltung.',
          'Estimated data in this browser, excluding app files and database overhead.'
        )}
      </p>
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
        <div>
          {current ? (
            <label>
              {title(current.id)} · {Math.floor(current.fraction * 100)}% <progress value={current.fraction} max={1} />
            </label>
          ) : (
            <p>{t('Downloadvolumen wird ermittelt …', 'Estimating download size …')}</p>
          )}
          <div className="actions">
            {current && t('Gesamt', 'Overall')}
            <progress value={progress} max={1} aria-label={t('Prüffortschritt', 'Check progress')} />
            <span role="status">{Math.floor(progress * 100)} %</span>
            <button onClick={() => active.current?.abort()}>{t('Abbrechen', 'Cancel')}</button>
          </div>
        </div>
      ) : (
        <>
          {editor && (
            <div>
              <p>
                <label>
                  <input
                    type="checkbox"
                    checked={fingerprint}
                    onChange={(event) => setFingerprint(event.target.checked)}
                  />{' '}
                  {t('Fehlende Dateifingerabdrücke ergänzen', 'Fill missing file fingerprints')}
                </label>
              </p>
              <p>
                <label>
                  <input type="checkbox" checked={duration} onChange={(event) => setDuration(event.target.checked)} />{' '}
                  {t('Fehlende Videolängen ergänzen', 'Fill missing durations')}
                </label>
              </p>
            </div>
          )}
          <button onClick={() => void inspect(true)}>{t('Integritätsprüfung starten', 'Start integrity check')}</button>
          {editor && (
            <>
              <h3>{t('Fehlende Videoinformationen ergänzen', 'Fill missing video information')}</h3>
              <p>
                {t(
                  `Ohne Dateifingerabdruck: ${missingHashes} · Ohne Laufzeit: ${missingLengths}`,
                  `Missing fingerprints: ${missingHashes} · Missing durations: ${missingLengths}`
                )}
              </p>
              <p>
                {t(
                  'Wähle oben mindestens eine Angabe aus. Nur betroffene Videos werden untersucht. Ein Fingerabdruck erfordert das ganze Video, die Laufzeit meist nur Ausschnitte. Das Downloadvolumen wird vor dem Start angezeigt.',
                  'Select at least one option above. Only affected videos are examined. A fingerprint requires the entire video, duration usually needs only parts. You will see the download estimate before starting.'
                )}
              </p>
              <button disabled={!duration && !fingerprint} onClick={() => void inspect(false)}>{t('Ergänzung starten', 'Fill missing information')}</button>
            </>
          )}
        </>
      )}
      {result && <p role="status">{result}</p>}
      {issues.length > 0 && (
        <>
          <p role="alert">
            {t('Fehlgeschlagene oder übersprungene Schritte', 'Failed or skipped steps')} (
            {issues.length})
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
