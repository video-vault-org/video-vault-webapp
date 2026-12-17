import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import type { Bootstrap, Keys, PlainVideo, User } from '../lib/types';
import { holdVideoView } from '../lib/mediaActivity';
import { mediaUrl, startDownload, subscribeDownloads, downloadSnapshot } from '../lib/mediaBridge';
import { json } from '../lib/api';
import { formatValue } from '../lib/catalog';
import { Dialog, ErrorMessage, useLanguage, useTask } from '../lib/ui';
import { clock } from '../lib/videoLinks';
import { Comments } from './Comments';
import { Downloads } from './Downloads';
import { ChapterList, ShareActions, useVideoLink } from './PlayerDetails';
import { WatchRoom } from './WatchRoom';
import { usePlayback } from './usePlayback';
import { OfflineVideo } from './OfflineVideo';
import './player.css';

interface VideoOverlayProps {
  video: PlainVideo;
  config: Bootstrap;
  keys: Keys;
  user: User;
  close: () => void;
  edit: (filesOnly?: boolean) => void;
  removed: () => Promise<void>;
  namespace?: string;
  autoPlay?: boolean;
  startAt?: number;
  roomId?: string;
  offline?: boolean;
  favorite?: boolean;
  toggleFavorite?: () => void;
}

const VideoOverlay = function ({
  video,
  config,
  keys,
  user,
  close,
  edit,
  removed,
  namespace,
  autoPlay,
  startAt,
  roomId,
  offline,
  favorite,
  toggleFavorite
}: VideoOverlayProps) {
  const { t, language } = useLanguage(),
    task = useTask();
  const downloads = useSyncExternalStore(subscribeDownloads, downloadSnapshot);
  const downloading = downloads.some((item) => item.status === 'starting' || item.status === 'streaming');
  const [src, setSrc] = useState(''),
    [comments, setComments] = useState(false);
  const { player, setPlayer, duration, resume, seek } = usePlayback({
    videoId: video.videoId,
    namespace,
    autoPlay,
    startAt
  });
  const { copy, feedback } = useVideoLink();
  const preventClose = t(
    'Das Schließen dieser Ansicht bricht den Download ab. Trotzdem schließen?',
    'Closing this view cancels the download. Close anyway?'
  );

  useLayoutEffect(holdVideoView, []);

  useEffect(() => {
    if (!downloading) return;
    const warn = function (event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    };

    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [downloading]);

  useEffect(() => {
    let disposed = false,
      release: (() => void) | undefined;
    void task.run(async () => {
      const result = await mediaUrl(video, keys, namespace);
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
  }, [video.videoId, video.lastModified, namespace]);

  const remove = function () {
    if (
      !confirm(
        t(
          'Video mit Dateien und Kommentaren endgültig löschen?',
          'Permanently delete this video, its files and comments?'
        )
      )
    )
      return;
    void task.run(async () => {
      await json(`/api/video/delete/${video.videoId}`, { lastModified: new Date().toISOString() }, 'DELETE');
      await removed();
      close();
    });
  };

  const disabled = !user.editor || task.pending || offline || downloading;

  return (
    <Dialog
      title={video.plainTitle}
      close={() => {
        if (!downloading || confirm(preventClose)) close();
      }}
    >
      <div className="player-layout">
        <div className="player-main">
          <div className="video-stage">
            {src ? (
              <video
                controls
                playsInline
                preload="metadata"
                src={src}
                ref={setPlayer}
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
          {resume > 0 && (
            <button className="link-button" onClick={() => seek(0)}>
              {t(`Fortgesetzt bei ${clock(resume)} · Von vorn beginnen`, `Resumed at ${clock(resume)} · Start over`)}
            </button>
          )}
          <ErrorMessage text={task.error} />
          <div className="actions">
            {toggleFavorite && (
              <button aria-pressed={favorite} onClick={toggleFavorite}>
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill={favorite ? 'currentColor' : 'none'}
                  stroke="currentColor"
                  strokeWidth="1.8"
                  aria-hidden="true"
                >
                  <path d="M12 21 3 12C-2 5 7 0 12 6c5-6 14-1 9 6Z" />
                </svg>
                {t('Favorit', 'Favourite')}
              </button>
            )}
            {src && (
              <a
                className="button"
                href={`${src}?download=1`}
                aria-disabled={downloading}
                onClick={async (event) => {
                  event.preventDefault();
                  if (!downloading) {
                    try {
                      await startDownload(src);
                    } catch {
                      task.setError(t('Download konnte nicht gestartet werden.', 'Download could not be started.'));
                    }
                  }
                }}
              >
                {t('Herunterladen', 'Download')}
              </a>
            )}
            {namespace && <OfflineVideo namespace={namespace} video={video} keys={keys} />}
            <details className="video-more">
              <summary>{t('Weitere Aktionen', 'More actions')}</summary>
              <div
                onClick={(event) => {
                  if ((event.target as Element).closest('button'))
                    event.currentTarget.closest('details')?.removeAttribute('open');
                }}
              >
                <ShareActions player={player} videoId={video.videoId} copy={copy} />
                <button disabled={disabled} onClick={() => edit()}>
                  {t('Bearbeiten', 'Edit')}
                </button>
                <button disabled={disabled} onClick={() => edit(true)}>
                  {t('Dateien ersetzen', 'Replace files')}
                </button>
                <button disabled={disabled} className="danger" onClick={remove}>
                  {t('Löschen', 'Delete')}
                </button>
              </div>
            </details>
          </div>
          {feedback}
          <Downloads mediaId={src.split('/')[2] ?? ''} />
          <small className="muted">
            {t(
              'Offline gespeicherte Videos sind auch ohne Internet verfügbar. Lass die Videoansicht und den App-Tab bis zum Ende des Downloads geöffnet und entsperrt. Schließen bricht den Download ab.',
              'Videos saved offline are available without internet. Keep the video view and app tab open and unlocked until the download finishes. Closing this view cancels the download.'
            )}
          </small>
          {player && duration > 0 && !offline && (
            <WatchRoom player={player} videoId={video.videoId} roomId={roomId} copy={copy} />
          )}
        </div>
        <div className="player-side">
          <div className="player-tabs">
            <button aria-pressed={!comments} onClick={() => setComments(false)}>
              {t('Details', 'Details')}
            </button>
            <button disabled={offline} aria-pressed={comments} onClick={() => setComments(true)}>
              {t('Kommentare', 'Comments')}
            </button>
          </div>
          {comments ? (
            <Comments
              videoId={video.videoId}
              keys={keys}
              user={user}
              close={() => setComments(false)}
              seek={seek}
              player={player}
              duration={duration}
            />
          ) : (
            <>
              <p className="recorded">
                {formatValue(video.recorded, { type: config.meta.recorded.withTime ? 'datetime' : 'date' }, language)}
              </p>
              <ChapterList player={player} description={video.plainDescription} duration={duration} seek={seek} />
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
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
};

export { VideoOverlay };
