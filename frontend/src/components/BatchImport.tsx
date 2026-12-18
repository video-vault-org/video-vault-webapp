import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../lib/api';
import { readFolder, type ImportRow } from '../lib/folderImport';
import type { Bootstrap, Keys, MetaField, PlainVideo } from '../lib/types';
import { Dialog, ErrorMessage, errorText, useLanguage } from '../lib/ui';
import type { UploadProgress as Progress } from '../lib/uploadFiles';
import { createVideo, DuplicateVideo } from '../lib/videoUpload';
import { UploadProgress, totalSize, useLeaveWarning } from './UploadProgress';

interface BatchProps {
  config: Bootstrap;
  namespace: string;
  keys: Keys;
  videos: PlainVideo[];
  close: () => void;
  saved: () => Promise<void>;
}

const exampleMetadata = function (fields: MetaField[], text: string) {
  const examples = {
    text: [text + ' 1', text + ' 2'],
    number: [1, 2],
    boolean: [true, false],
    date: ['2026-01-02', '2026-01-03'],
    datetime: ['2026-01-02T14:30:00Z', '2026-01-03T09:00:00Z']
  };
  return Object.fromEntries(
    fields.map((field) => {
      const values = field.options ?? examples[field.type];
      return [field.key, field.multiple ? values.slice(0, 2) : values[0]];
    })
  );
};

const BatchImport = function ({ config, namespace, keys, videos, close, saved }: BatchProps) {
  const { t } = useLanguage();
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [messages, setMessages] = useState<Record<number, string>>({});
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [current, setCurrent] = useState(-1);
  const [processed, setProcessed] = useState(0);
  const [progress, setProgress] = useState<Progress>();
  const started = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const selection = useRef(0);
  const imported = useRef<PlainVideo[]>([]);
  const completed = useRef(new Set<number>());
  const selected = rows[current]?.draft;
  useLeaveWarning(pending);

  useEffect(() => () => controller.current?.abort(), []);

  const choose = async function (files: File[]) {
    const version = ++selection.current;
    setError('');
    setRows([]);
    setMessages({});
    setProcessed(0);
    completed.current.clear();
    try {
      const loaded = await readFolder(files, config.meta.fields);
      if (version === selection.current) setRows(loaded);
    } catch {
      if (version === selection.current)
        setError(t('Keine gültige videos.json im gewählten Ordner.', 'No valid videos.json in the selected folder.'));
    }
  };

  const start = async function () {
    const abort = new AbortController();
    controller.current = abort;
    setPending(true);
    setError('');
    setProcessed(0);
    let added = 0;
    try {
      for (const [index, row] of rows.entries()) {
        if (abort.signal.aborted) break;
        if (!row.draft || completed.current.has(index)) {
          setProcessed(index + 1);
          continue;
        }
        setProgress(undefined);
        setCurrent(index);
        let message = '';
        try {
          const item = await createVideo(row.draft, {
            namespace,
            keys,
            videos: [...videos, ...imported.current],
            signal: abort.signal,
            onProgress: (next) => {
              if (!next.encrypted) started.current = performance.now();
              setProgress(next);
            }
          });
          imported.current.push(item);
          added++;
          completed.current.add(index);
          message = t('Gespeichert', 'Saved');
        } catch (reason) {
          if (abort.signal.aborted) break;
          if (reason instanceof DuplicateVideo) {
            message = t('Duplikat übersprungen', 'Duplicate skipped');
            completed.current.add(index);
          } else {
            message = errorText(reason, t);
            if (reason instanceof ApiError && [401, 403].includes(reason.status)) abort.abort();
          }
        }
        setMessages((old) => ({ ...old, [index]: message }));
        setProgress(undefined);
        setProcessed(index + 1);
      }
    } finally {
      setCurrent(-1);
      setProgress(undefined);
      if (added) await saved().catch((reason) => setError(errorText(reason, t)));
      setPending(false);
      controller.current = null;
    }
  };

  const requestClose = function () {
    if (!pending || confirm(t('Import unterbrechen und schließen?', 'Interrupt the import and close?'))) close();
  };

  const errors = {
    media: t('Datei fehlt oder hat ein ungeeignetes Format', 'Missing file or unsupported format'),
    fields: t('Metadaten passen nicht zur Konfiguration', 'Metadata does not match the configuration'),
    invalid: t('Ungültiger Titel, Beschreibung oder Datum', 'Invalid title, description or date')
  };
  const total = rows.length ? Math.min(1, (processed + (progress?.uploaded ?? 0)) / rows.length) : 0;
  return (
    <Dialog title={t('Ordner importieren', 'Import folder')} close={requestClose}>
      <div className="batch-import">
        <p>
          {t(
            'Wähle einen Ordner mit videos.json und den darin genannten Video- und Bilddateien. Fehlerhafte Einträge und erkannte Duplikate werden übersprungen.',
            'Choose a folder with videos.json and its referenced video and image files. Invalid entries and detected duplicates are skipped.'
          )}
        </p>
        <details>
          <summary>{t('Beispiel für videos.json', 'Sample videos.json')}</summary>
          <pre className="prewrap">
            {JSON.stringify(
              [
                {
                  title: t('Urlaub', 'Holiday'),
                  description: '',
                  recorded: config.meta.recorded.withTime ? '2026-01-02T14:30:00Z' : '2026-01-02',
                  videoFile: 'clip.mp4',
                  thumbnailFile: 'cover.webp',
                  meta: exampleMetadata(config.meta.fields, t('Beispiel', 'Example'))
                }
              ],
              null,
              2
            )}
          </pre>
          <small>
            {t(
              'Trage Metadaten unter „meta“ mit den Feldschlüsseln aus dem Beispiel ein. Verwende für Mehrfachwerte ein JSON-Array, auch bei nur einem Wert.',
              'Enter metadata under “meta” using the field keys shown in the example. Use a JSON array for multi-value fields, even for a single value.'
            )}
          </small>
        </details>
        <label>
          {t('Ordner auswählen', 'Select folder')}
          <input
            type="file"
            multiple
            ref={(element) => element?.setAttribute('webkitdirectory', '')}
            disabled={pending}
            onChange={(event) => void choose(Array.from(event.target.files ?? []))}
          />
        </label>
        <ErrorMessage text={error} />
        {rows.length > 0 && (
          <>
            <label>
              {t('Gesamtfortschritt', 'Total progress')} · {processed}/{rows.length}
              <progress max={1} value={total} />
            </label>
            {selected && (
              <>
                <strong>{selected.title}</strong>
                <UploadProgress
                  total={totalSize(selected.video, selected.thumbnail)}
                  start={started.current}
                  progress={progress ?? { uploaded: 0, encrypted: 0 }}
                />
              </>
            )}
            {pending ? (
              <button onClick={() => controller.current?.abort()}>{t('Import unterbrechen', 'Pause import')}</button>
            ) : (
              <button
                className="primary"
                disabled={!rows.some((row, i) => row.draft && !completed.current.has(i))}
                onClick={() => void start()}
              >
                {processed ? t('Import fortsetzen', 'Resume import') : t('Import starten', 'Start import')}
              </button>
            )}
            <ol>
              {rows.map((row, i) => (
                <li key={i}>
                  {row.name} ·{' '}
                  {row.error
                    ? errors[row.error]
                    : current === i
                      ? t('In Arbeit', 'Processing')
                      : (messages[i] ?? t('Bereit', 'Ready'))}
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </Dialog>
  );
};

export { BatchImport };
