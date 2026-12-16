import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../lib/ui';

interface Frame {
  time: number;
  file: File;
  src: string;
}

const clock = function (time: number) {
  return [Math.floor(time / 60), Math.floor(time % 60)].map((value) => String(value).padStart(2, '0')).join(':');
};

/** Decode only a few frames from a local object URL, preserving aspect ratio. */
const capture = async function (player: HTMLVideoElement, time: number, signal: AbortSignal): Promise<Frame> {
  const ready = new Promise<void>((resolve, reject) => {
    const finish = (event: Event) => {
      player.removeEventListener('seeked', finish);
      player.removeEventListener('error', finish);
      signal.removeEventListener('abort', finish);
      if (event.type === 'seeked') resolve();
      else reject(new Error('Frame unavailable'));
    };

    player.addEventListener('seeked', finish);
    player.addEventListener('error', finish);
    signal.addEventListener('abort', finish);
  });
  player.currentTime = time;
  await ready;
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1280 / player.videoWidth, 720 / player.videoHeight);
  canvas.width = Math.max(1, Math.round(player.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(player.videoHeight * scale));
  canvas.getContext('2d')!.drawImage(player, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.84));
  signal.throwIfAborted();
  if (!blob) throw new Error('No frame');
  return { file: new File([blob], 'thumbnail.jpg', { type: blob.type }), src: URL.createObjectURL(blob), time };
};

const FramePicker = function ({
  file,
  selected,
  onSelect
}: {
  file: File;
  selected?: File;
  onSelect: (file: File) => void;
}) {
  const { t } = useLanguage();
  const player = useRef<HTMLVideoElement>(null);
  const [frames, setFrames] = useState<Frame[]>([]);
  const [manual, setManual] = useState<Frame>();
  const [error, setError] = useState(false);
  const [position, setPosition] = useState(0);
  const [busy, setBusy] = useState(true);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    const element = player.current!;
    const src = URL.createObjectURL(file);
    const controller = new AbortController();
    abort.current = controller;
    const images: string[] = [];
    setFrames([]);
    setManual(undefined);
    setError(false);
    setBusy(true);
    setPosition(0);
    const fail = function () {
      if (!controller.signal.aborted) setError(true);
    };

    element.onerror = fail;
    element.onloadedmetadata = async () => {
      try {
        if (!Number.isFinite(element.duration) || !element.duration) throw new Error('No duration');
        for (const fraction of [0.1, 0.35, 0.6, 0.85]) {
          const frame = await capture(element, element.duration * fraction, controller.signal);
          if (controller.signal.aborted) {
            URL.revokeObjectURL(frame.src);
            return;
          }
          images.push(frame.src);
          setFrames((items) => [...items, frame]);
        }
        element.currentTime = 0;
        setBusy(false);
      } catch {
        fail();
      }
    };
    element.src = src;
    return () => {
      controller.abort();
      element.onloadedmetadata = element.onerror = null;
      element.removeAttribute('src');
      element.load();
      URL.revokeObjectURL(src);
      images.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [file]);

  useEffect(
    () => () => {
      if (manual) URL.revokeObjectURL(manual.src);
    },
    [manual]
  );

  const choose = async function () {
    const controller = abort.current!;
    setBusy(true);
    try {
      const frame = await capture(player.current!, position, controller.signal);
      if (controller.signal.aborted) return URL.revokeObjectURL(frame.src);
      setManual(frame);
      onSelect(frame.file);
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  return (
    <section className="frame-picker">
      <video hidden={error || frames.length < 4} muted playsInline preload="metadata" ref={player} />
      <strong>{t('Vorschaubild aus dem Video wählen', 'Choose a frame from the video')}</strong>
      <div className="frame-options">
        {(manual ? [...frames, manual] : frames).map(({ time, src, file }) => (
          <button type="button" key={src} aria-pressed={selected === file} onClick={() => onSelect(file)}>
            <img src={src} alt="" />
            {clock(time)}
          </button>
        ))}
      </div>
      {error ? (
        <small>
          {t(
            'Bildauswahl nicht verfügbar. Bitte eigenes Bild auswählen.',
            'Preview unavailable. Choose your own image.'
          )}
        </small>
      ) : (
        <>
          <label>
            {t('Zeitpunkt', 'Position')} · {clock(position)}
            <input
              type="range"
              min={0}
              max={Number.isFinite(player.current?.duration) ? Math.max(0, player.current!.duration - 0.01) : 0}
              step={0.01}
              disabled={busy}
              value={position}
              onChange={(event) => {
                const value = Number(event.target.value);
                setPosition(value);
                if (player.current) player.current.currentTime = value;
              }}
            />
          </label>
          <button type="button" disabled={busy} onClick={() => void choose()}>
            {t('Bild an dieser Stelle verwenden', 'Use frame at this position')}
          </button>
        </>
      )}
    </section>
  );
};

export { FramePicker };
