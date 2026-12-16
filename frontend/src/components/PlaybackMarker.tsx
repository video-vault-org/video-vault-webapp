import { get } from '../lib/cache';
import { useEffect, useState } from 'react';
import { durationLabel } from '../lib/browse';
import { useLanguage } from '../lib/ui';

interface Position {
  duration: number;
  position: number;
}

const PlaybackMarker = function ({
  namespace,
  videoId,
  duration
}: {
  namespace: string;
  videoId: string;
  duration: unknown;
}) {
  const { t } = useLanguage();
  const [saved, setSaved] = useState<Position>();
  useEffect(() => {
    const key = namespace + 'position:' + videoId;
    let pending = true;
    const update = function (event: Event) {
      const detail = (event as CustomEvent<Position & { videoId: string }>).detail;
      if (detail.videoId !== videoId) return;
      pending = false;
      setSaved(detail);
    };

    window.addEventListener('vault:position', update);
    void get<Position>(key)
      .then((value) => {
        if (pending) setSaved(value);
      })
      .catch(() => {});
    return () => {
      pending = false;
      window.removeEventListener('vault:position', update);
    };
  }, [namespace, videoId]);
  const label = durationLabel(duration ?? saved?.duration);
  const resumed =
    saved &&
    saved.position > 0 &&
    saved.position < saved.duration &&
    (!duration || Math.abs(Number(duration) - saved.duration) < 1);
  return (
    <>
      {label && <span className="duration">{label}</span>}
      {resumed && (
        <progress
          className="playback-marker"
          aria-label={t('Wiedergabefortschritt', 'Playback progress')}
          value={saved.position}
          max={saved.duration}
        />
      )}
    </>
  );
};

export { PlaybackMarker };
