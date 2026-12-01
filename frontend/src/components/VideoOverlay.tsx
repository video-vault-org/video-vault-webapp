import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Bootstrap, Keys, PlainVideo, User } from '../lib/types';
import { mediaUrl, startDownload, subscribeDownloads, downloadSnapshot } from '../lib/mediaBridge';
import { json } from '../lib/api';
import { formatValue } from '../lib/catalog';
import { Dialog, ErrorMessage, useLanguage, useTask } from '../lib/ui';
import { Comments } from './Comments';
import { Downloads } from './Downloads';

const VideoOverlay = function ({
  video,
  config,
  keys,
  user,
  close,
  edit,
  removed
}: {
  video: PlainVideo;
  config: Bootstrap;
  keys: Keys;
  user: User;
  close: () => void;
  edit: () => void;
  removed: () => Promise<void>;
}) {
  const { t, language } = useLanguage(),
    task = useTask();
  const downloads = useSyncExternalStore(subscribeDownloads, downloadSnapshot);
  const downloading = downloads.some((item) => item.status === 'starting' || item.status === 'streaming');
  const [src, setSrc] = useState(''),
    [comments, setComments] = useState(false);

  useEffect(() => {
    let disposed = false,
      release: (() => void) | undefined;
    void task.run(async () => {
      const result = await mediaUrl(video, keys);
      if (disposed) result.dispose();
      else {
        release = result.dispose;
        setSrc(result.url);
      }
    });
    return () => {
      disposed = true;
      release?.();
    };
  }, [video.videoId, video.lastModified]);

  return (
    <>
      <Dialog title={video.plainTitle} close={close}>
        <div className="video-stage">
          {src ? (
            <video
              controls
              playsInline
              preload="metadata"
              src={src}
              onError={() =>
                task.setError(
                  t(
                    'Wiedergabe fehlgeschlagen. Verbindung oder Dateiformat prüfen.',
                    'Playback failed. Check the connection or file format.'
                  )
                )
              }
            />
          ) : (
            <p>{t('Player wird vorbereitet …', 'Preparing player …')}</p>
          )}
        </div>
        <ErrorMessage text={task.error} />
        <div className="actions">
          {src && (
            <a className="button" href={`${src}?download=1`} aria-disabled={downloading} onClick={async (event) => {
              event.preventDefault();
              if (!downloading) {
                try {
                  await startDownload(src);
                } catch {
                  task.setError(t('Download konnte nicht gestartet werden.', 'Download could not be started.'));
                }
              }
            }}>
              {t('Herunterladen', 'Download')}
            </a>
          )}
          <button onClick={() => setComments(true)}>{t('Kommentare', 'Comments')}</button>
          <button disabled={!user.editor || task.pending} onClick={edit}>
            {t('Bearbeiten', 'Edit')}
          </button>
          <button
            className="danger"
            disabled={!user.editor || task.pending}
            onClick={() => {
              if (
                confirm(
                  t(
                    'Video mit Dateien und Kommentaren endgültig löschen?',
                    'Permanently delete this video, its files and comments?'
                  )
                )
              )
                void task.run(async () => {
                  await json(
                    `/api/video/delete/${video.videoId}`,
                    { lastModified: new Date().toISOString() },
                    'DELETE'
                  );
                  await removed();
                  close();
                });
            }}
          >
            {t('Löschen', 'Delete')}
          </button>
        </div>
        <Downloads mediaId={src.split('/')[2] ?? ''} />
        <p className="recorded">
          {formatValue(video.recorded, { type: config.meta.recorded.withTime ? 'datetime' : 'date' }, language)}
        </p>
        <p className="prewrap">{video.plainDescription}</p>
        <dl className="details">
          {config.meta.fields
            .filter((f) => f.showInDetails)
            .map((f) => (
              <div key={f.key}>
                <dt>{f.name[language]}</dt>
                <dd>{formatValue(video.meta[f.key], f, language)}</dd>
              </div>
            ))}
        </dl>
        <small className="muted">
          {t(
            'Für Wiedergabe und Downloads ist eine Internetverbindung erforderlich. Lass diese Videoansicht und den App-Tab geöffnet und entsperrt, bis der Download abgeschlossen ist. Das Schließen dieser Ansicht bricht den Download ab.',
            'Playback and downloads require an internet connection. Keep this video view and the app tab open and unlocked until the download finishes. Closing this view cancels the download.'
          )}
        </small>
      </Dialog>
      {comments && <Comments videoId={video.videoId} keys={keys} user={user} close={() => setComments(false)} />}
    </>
  );
};

export { VideoOverlay };
