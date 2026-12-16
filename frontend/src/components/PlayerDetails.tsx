import { useEffect, useMemo, useState } from 'react';
import { chapters, clock, videoLink } from '../lib/videoLinks';
import { useLanguage } from '../lib/ui';
import { Timecodes } from './Timecodes';

interface Props {
  videoId: string;
  description: string;
  player: HTMLVideoElement | null;
  duration: number;
  seek: (time: number) => void;
}

const ChapterList = function ({ description, player, duration, seek }: Omit<Props, 'videoId'>) {
  const { t } = useLanguage();
  const entries = useMemo(() => chapters(description, duration), [description, duration]);

  useEffect(() => {
    if (!player || !entries.length || typeof VTTCue === 'undefined' || !player.addTextTrack) return;
    const track = player.addTextTrack('chapters', t('Kapitel', 'Chapters'));
    track.mode = 'hidden';
    for (const [index, [time, name]] of entries.entries()) {
      track.addCue(new VTTCue(time, entries[index + 1]?.[0] ?? duration, name));
    }
    return () => {
      track.mode = 'disabled';
    };
  }, [player, entries, duration]);

  return (
    <>
      {entries.length > 0 && (
        <nav className="chapters" aria-label={t('Kapitel', 'Chapters')}>
          <strong>{t('Kapitel', 'Chapters')}</strong>
          {entries.map(([time, name]) => (
            <button key={time} onClick={() => seek(time)}>
              <span>{clock(time)}</span>
              {name}
            </button>
          ))}
        </nav>
      )}
      <p className="prewrap">
        <Timecodes text={description} duration={duration} seek={seek} />
      </p>
    </>
  );
};

const useVideoLink = function () {
  const [shared, setShared] = useState('');
  const [manual, setManual] = useState('');
  const { t } = useLanguage();

  const copy = async function (link: string) {
    setManual('');
    try {
      await navigator.clipboard.writeText(link);
      setShared(link);
    } catch {
      setShared('');
      setManual(link);
    }
  };

  useEffect(() => {
    if (!shared) return;
    const timeout = setTimeout(() => setShared(''), 3500);
    return () => clearTimeout(timeout);
  }, [shared]);

  const feedback = shared ? (
    <p role="status">{t('Link kopiert.', 'Link copied.')}</p>
  ) : manual ? (
    <label className="field">
      {t('Link manuell kopieren', 'Copy link manually')}
      <input readOnly value={manual} onFocus={(event) => event.target.select()} />
    </label>
  ) : null;
  return { copy, feedback };
};

const ShareActions = function ({
  videoId,
  player,
  copy
}: Pick<Props, 'videoId' | 'player'> & { copy: (link: string) => void }) {
  const { t } = useLanguage();
  return (
    <>
      <button onClick={() => copy(videoLink({ videoId }))}>{t('Videolink kopieren', 'Copy video link')}</button>
      <button disabled={!player} onClick={() => copy(videoLink({ videoId, startAt: player?.currentTime }))}>
        {t('Link mit Zeitposition kopieren', 'Copy link at current time')}
      </button>
    </>
  );
};

export { ChapterList, ShareActions, useVideoLink };
