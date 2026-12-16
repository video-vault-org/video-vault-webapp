import { useState, useRef, useId, useEffect } from 'react';
import type { Bootstrap, Keys, PlainVideo, Video } from '../lib/types';
import { Dialog, Field, ErrorMessage, useLanguage, useTask } from '../lib/ui';
import { MetadataFields, validateMetadata } from './MetadataFields';
import { Compatibility } from './Compatibility';
import { inspect, type MediaReport } from '../lib/compatibility';
import { encryptText, sign, verify } from '../lib/crypto';
import { json } from '../lib/api';
import { type UploadProgress as Progress } from '../lib/uploadFiles';
import { createVideo, uploadMedia, mediaMetadata, DuplicateVideo } from '../lib/videoUpload';
import { forgetUpload } from '../lib/uploadResume';
import { FramePicker } from './FramePicker';
import { UploadProgress, totalSize, useLeaveWarning } from './UploadProgress';

const VideoForm = function ({
  existing,
  videos,
  namespace,
  filesOnly = false,
  config,
  keys,
  close,
  saved
}: {
  existing?: PlainVideo;
  videos: PlainVideo[];
  namespace: string;
  filesOnly?: boolean;
  config: Bootstrap;
  keys: Keys;
  close: () => void;
  saved: () => Promise<void>;
}) {
  const { t } = useLanguage(),
    task = useTask();
  const initialRecorded = existing
    ? config.meta.recorded.withTime
      ? new Date(Date.parse(existing.recorded) - new Date(existing.recorded).getTimezoneOffset() * 60000)
          .toISOString()
          .slice(0, 19)
      : existing.recorded.slice(0, 10)
    : '';
  const [title, setTitle] = useState(existing?.plainTitle ?? ''),
    [description, setDescription] = useState(existing?.plainDescription ?? ''),
    [recorded, setRecorded] = useState(initialRecorded),
    [meta, setMeta] = useState(existing?.meta ?? {}),
    [video, setVideo] = useState<File>(),
    [thumbnail, setThumbnail] = useState<File>(),
    [report, setReport] = useState<MediaReport>(),
    [analysis, setAnalysis] = useState(false),
    [progress, setProgress] = useState<Progress>(),
    [fromVideo, setFromVideo] = useState(false);
  const started = useRef(0);
  const thumbnailInput = useRef<HTMLInputElement>(null);
  const dirty = Boolean(
    video ||
      thumbnail ||
      title !== (existing?.plainTitle ?? '') ||
      description !== (existing?.plainDescription ?? '') ||
      recorded !== initialRecorded ||
      JSON.stringify(meta) !== JSON.stringify(existing?.meta ?? {})
  );
  useLeaveWarning(dirty || task.pending);

  const requestClose = function () {
    if (
      (!dirty && !task.pending) ||
      confirm(
        t(
          'Änderungen verwerfen und laufende Übertragung unterbrechen?',
          'Discard changes and interrupt any active transfer?'
        )
      )
    )
      close();
  };

  const selection = useRef(0);
  const transfer = useRef<AbortController | undefined>(undefined);

  useEffect(() => () => transfer.current?.abort(), []);

  const videoHintId = useId();
  const thumbnailHintId = useId();

  const selected = async function (file: File | undefined) {
    const version = ++selection.current;
    setVideo(file);
    if (fromVideo) {
      setThumbnail(undefined);
      setFromVideo(false);
    }
    setReport(undefined);
    if (!file) {
      setAnalysis(false);
      return;
    }
    setAnalysis(true);
    try {
      const value = await inspect(file);
      if (version === selection.current) setReport(value);
    } catch {
      task.setError(
        t(
          'Medienanalyse fehlgeschlagen. Kompatibilität unbekannt; du kannst fortfahren.',
          'Media analysis failed. Compatibility is unknown; you may proceed.'
        )
      );
    } finally {
      if (version === selection.current) setAnalysis(false);
    }
  };

  const submit = async function () {
    const controller = new AbortController();
    const { signal } = controller;
    transfer.current = controller;
    const input = {
      keys,
      videos,
      namespace,
      signal,
      report,
      confirmDuplicate: (name: string) =>
        confirm(t(`Bereits vorhanden: „${name}“. Trotzdem hochladen?`, `Already present: “${name}”. Upload anyway?`)),
      onProgress: (next: Progress) => {
        if (!next.encrypted) started.current = performance.now();
        setProgress(next);
      }
    };
    let declined = false;
    await task.run(async () => {
      const metadata = filesOnly && existing ? { ...existing.meta } : validateMetadata(config.meta.fields, meta);
      try {
        if (!existing) {
          if (!video || !thumbnail) throw new Error('Missing media');
          await createVideo(
            { title, description, recorded: new Date(recorded).toISOString(), meta: metadata, video, thumbnail },
            input
          );
        } else {
          const videoId = existing.videoId;
          let state = await json<Video>(`/api/video/find/${videoId}`);
          await verify(state, keys);
          if (state.hmac !== existing.hmac) throw new Error('Video changed');
          const changes: [string, string, unknown][] = [];
          if (video || thumbnail) {
            const files: { kind: 'video' | 'thumbnail'; file: File }[] = [];
            if (video) files.push({ kind: 'video', file: video });
            if (thumbnail) files.push({ kind: 'thumbnail', file: thumbnail });
            const { session, hash } = await uploadMedia(files, input, videoId);
            if (video) state.videoMimeType = report?.mime || video.type || 'application/octet-stream';
            if (thumbnail) state.thumbnailMimeType = thumbnail.type || 'image/jpeg';
            state.lastModified = new Date().toISOString();
            state.hmac = await sign(state, keys);
            await json(
              `/api/video/change/files/${videoId}`,
              {
                ...(video ? { videoMimeType: state.videoMimeType } : {}),
                ...(thumbnail ? { thumbnailMimeType: state.thumbnailMimeType } : {}),
                lastModified: state.lastModified,
                hmac: state.hmac
              },
              'PATCH'
            );
            await forgetUpload(session);
            if (hash) changes.push(['metadata', 'meta', mediaMetadata(metadata, hash, report)]);
          }
          if (!video && JSON.stringify(metadata) !== JSON.stringify(existing.meta))
            changes.push(['metadata', 'meta', metadata]);
          if (title !== existing.plainTitle)
            changes.push(['title', 'title', await encryptText(title, 'title', videoId, keys)]);
          if (description !== existing.plainDescription)
            changes.push(['description', 'description', await encryptText(description, 'description', videoId, keys)]);
          if (recorded !== initialRecorded) changes.push(['recorded', 'recorded', new Date(recorded).toISOString()]);
          for (const [route, property, value] of changes) {
            state = { ...state, [property]: value, lastModified: new Date().toISOString() };
            state.hmac = await sign(state, keys);
            await json(
              `/api/video/change/${route}/${videoId}`,
              { [route]: value, lastModified: state.lastModified, hmac: state.hmac },
              'PATCH'
            );
          }
        }
      } catch (error) {
        if (error instanceof DuplicateVideo) {
          declined = true;
          return;
        }
        throw error;
      }
      await saved();
      close();
    });
    if (signal.aborted || declined) task.setError('');
    transfer.current = undefined;
    setProgress(undefined);
  };

  return (
    <Dialog
      title={
        filesOnly
          ? t('Dateien ersetzen', 'Replace files')
          : existing
            ? t('Video bearbeiten', 'Edit video')
            : t('Video hinzufügen', 'Add video')
      }
      close={requestClose}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset disabled={task.pending}>
          {!filesOnly && (
            <>
              <div className="form-grid">
                <Field label={t('Titel', 'Title')}>
                  <input required value={title} maxLength={512} onChange={(e) => setTitle(e.target.value)} />
                </Field>
                <Field label={t('Aufgezeichnet', 'Recorded')}>
                  <input
                    required
                    type={config.meta.recorded.withTime ? 'datetime-local' : 'date'}
                    step={config.meta.recorded.withTime ? '1' : undefined}
                    value={recorded}
                    onChange={(e) => setRecorded(e.target.value)}
                  />
                </Field>
              </div>
              <Field label={t('Beschreibung', 'Description')}>
                <textarea
                  value={description}
                  maxLength={200000}
                  rows={4}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </Field>
              <MetadataFields fields={config.meta.fields} value={meta} onChange={setMeta} videos={videos} />
            </>
          )}
          <div className="form-grid">
            <div>
              <Field
                label={
                  existing
                    ? t('Videodatei ersetzen (optional)', 'Replace video file (optional)')
                    : t('Videodatei', 'Video file')
                }
              >
                <input
                  type="file"
                  accept="video/*,.mkv,.mov,.mp4,.webm"
                  required={!existing}
                  aria-describedby={videoHintId}
                  onChange={(e) => void selected(e.target.files?.[0])}
                />
              </Field>
              <small id={videoHintId} className="muted">
                {t(
                  'Für breite Browser-Unterstützung empfohlen: MP4 - Web Optimized (H.264/AVC (x264), Profil Main oder High, Level 4.1, 8 Bit / 4:2:0, maximal 1080p und 30 fps, AAC Stereo)',
                  'Recommended for broad browser support: MP4 - Web Optimized (H.264/AVC (x264), Main or High profile, level 4.1, 8-bit / 4:2:0, at most 1080p and 30 fps, AAC stereo)'
                )}
              </small>
            </div>
            <div>
              <Field
                label={
                  existing
                    ? t('Thumbnail ersetzen (optional)', 'Replace thumbnail (optional)')
                    : t('Thumbnail', 'Thumbnail')
                }
              >
                <input
                  type="file"
                  accept="image/*"
                  ref={thumbnailInput}
                  required={!existing && !thumbnail}
                  aria-describedby={thumbnailHintId}
                  onChange={(e) => {
                    setThumbnail(e.target.files?.[0]);
                    setFromVideo(false);
                  }}
                />
              </Field>
              <small id={thumbnailHintId} className="muted">
                {t(
                  'Empfohlen: 1280 × 720 Pixel (16:9), WebP oder JPEG, Qualität ca. 80–85 %, möglichst unter 200 KB. Andere Seitenverhältnisse werden beschnitten. Wichtige Bildinhalte und Text mit Abstand zum Rand platzieren.',
                  'Recommended: 1280 × 720 pixels (16:9), WebP or JPEG, quality around 80–85%, ideally below 200 KB. Other aspect ratios are cropped. Keep important content and text away from the edges.'
                )}
              </small>
            </div>
          </div>
          {video && (
            <FramePicker
              file={video}
              selected={thumbnail}
              onSelect={(frame) => {
                if (thumbnailInput.current) thumbnailInput.current.value = '';
                setThumbnail(frame);
                setFromVideo(true);
              }}
            />
          )}
          {analysis && (
            <p role="status">{t('Container und Codecs werden geprüft …', 'Checking container and codecs …')}</p>
          )}
          {report && <Compatibility report={report} />}
          <p className="muted">
            {t(
              'Dateien werden im Browser paketweise verschlüsselt und hochgeladen. Änderungen werden schrittweise gespeichert; bei Fehlern können Teiländerungen bestehen bleiben.',
              'Files are encrypted and uploaded in packets in your browser. Changes are saved in steps; errors may leave partial changes.'
            )}
          </p>
          <ErrorMessage text={task.error} />
          {progress && (
            <UploadProgress progress={progress} total={totalSize(video, thumbnail)} start={started.current} />
          )}
          <button className="primary" disabled={analysis || task.pending || (filesOnly && !video && !thumbnail)}>
            {task.pending ? t('Speichern …', 'Saving …') : t('Speichern', 'Save')}
          </button>
        </fieldset>
        {task.pending &&
          transfer.current &&
          !transfer.current.signal.aborted &&
          (!progress || progress.uploaded < 1) && (
            <button type="button" onClick={() => transfer.current?.abort()}>
              {t('Upload unterbrechen', 'Pause upload')}
            </button>
          )}
        <p className="muted">
          {t(
            'Zum Fortsetzen dieselben Dateien auf diesem Gerät erneut auswählen. Solange die temporären Dateien vorliegen, bleiben bestätigte Pakete erhalten.',
            'To resume, select the same files again on this device. Confirmed packets are kept while temporary files remain available.'
          )}
        </p>
      </form>
    </Dialog>
  );
};

export { VideoForm };
