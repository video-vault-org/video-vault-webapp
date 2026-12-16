import { useEffect, useRef, useState } from 'react';
import { json } from '../lib/api';
import { useLanguage } from '../lib/ui';
import { videoLink } from '../lib/videoLinks';

interface RoomState {
  roomId: string;
  revision: number;
  position: number;
  playing: boolean;
  members: string[];
}

interface Props {
  videoId: string;
  roomId?: string;
  player: HTMLVideoElement;
  copy: (link: string) => void;
}

/** Synchronize controls only. All clients retrieve and decrypt their own copy of the video. */
const WatchRoom = function ({ videoId, roomId, player, copy }: Props) {
  const { t } = useLanguage();
  const [members, setMembers] = useState<string[]>([]);
  const [active, setActive] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = useRef<string>(undefined);

  useEffect(() => {
    if (!active) return;
    let disposed = false,
      remoteSeek: number | undefined,
      revision = -1;
    let playing = !player.paused;
    let sending = false;
    let next: { playing: boolean; position: number } | undefined;
    const clientId = crypto.randomUUID();

    const call = (data: object) =>
      json<RoomState>('/api/room', { videoId, clientId, roomId: current.current, ...data });

    const fail = function () {
      if (disposed) return;
      setFailed(true);
      setActive(false);
    };

    const apply = function (state: RoomState) {
      if (disposed || state.revision < revision) return;
      revision = state.revision;
      setMembers(state.members);
      if (sending || next || player.seeking) return;
      const position = Math.min(state.position, player.duration);
      if (Math.abs(player.currentTime - position) > (state.playing ? 0.8 : 0.1)) {
        remoteSeek = position;
        player.currentTime = position;
      }
      playing = state.playing && position < player.duration;
      if (!playing) {
        setBlocked(false);
        player.pause();
      } else if (player.paused) {
        void player.play().catch(() => {
          if (!disposed && playing) setBlocked(true);
        });
      }
    };

    // Serialize local controls. A scrub or fast play/pause sequence only needs the latest pending state.
    const send = async function () {
      next = { playing: !player.paused, position: player.currentTime };
      if (sending) return;
      sending = true;
      try {
        while (!disposed && next) {
          const playback = next;
          next = undefined;
          apply(await call({ playback }));
        }
      } catch {
        fail();
      } finally {
        sending = false;
      }
    };

    const change = function () {
      setBlocked(false);
      if (playing === !player.paused) return;
      playing = !player.paused;
      void send();
    };

    const seek = function () {
      const wasRemote = remoteSeek !== undefined && Math.abs(player.currentTime - remoteSeek) < 0.6;
      remoteSeek = undefined;
      if (!wasRemote) void send();
    };

    const connect = async function () {
      try {
        current.current = roomId;
        const initial = await call(roomId ? {} : { playback: { playing, position: player.currentTime } });
        if (disposed) {
          await call({ roomId: initial.roomId, leave: true });
          return;
        }
        current.current = initial.roomId;
        apply(initial);
        player.addEventListener('play', change);
        player.addEventListener('pause', change);
        player.addEventListener('seeked', seek);
        while (!disposed) apply(await call({ revision }));
      } catch {
        fail();
      }
    };

    void connect();
    return () => {
      disposed = true;
      player.removeEventListener('play', change);
      player.removeEventListener('pause', change);
      player.removeEventListener('seeked', seek);
      if (current.current) void call({ leave: true }).catch(() => {});
      current.current = undefined;
      setMembers([]);
      setBlocked(false);
    };
  }, [active, player, roomId, videoId]);

  return (
    <section className="watch-room">
      {!active ? (
        <button
          onClick={() => {
            setFailed(false);
            setActive(true);
          }}
        >
          {roomId ? t('Kinoabend beitreten', 'Join watch party') : t('Kinoabend starten', 'Start watch party')}
        </button>
      ) : (
        <>
          <strong>{t('Gemeinsamer Kinoabend', 'Watch party')}</strong>
          <p aria-live="polite">
            {members.length ? members.join(' · ') : t('Verbindung wird aufgebaut …', 'Connecting …')}
          </p>
          {blocked && (
            <button onClick={() => void player.play().catch(() => setBlocked(true))}>
              {t('Wiedergabe erlauben', 'Allow playback')}
            </button>
          )}
          <button disabled={!members.length} onClick={() => copy(videoLink({ videoId, roomId: current.current }))}>
            {t('Raumlink kopieren', 'Copy room link')}
          </button>
          <button onClick={() => setActive(false)}>{t('Verlassen', 'Leave')}</button>
        </>
      )}
      <small>
        {t(
          'Alle im Raum sehen deinen Anzeigenamen und können abspielen, pausieren und spulen.',
          'Everyone in the room can see your display name and play, pause or seek.'
        )}
      </small>
      {failed && (
        <p role="alert">
          {t(
            'Raum nicht verfügbar. Bitte erneut versuchen oder einen neuen Raumlink anfordern.',
            'Room unavailable. Try again or request a new room link.'
          )}
        </p>
      )}
    </section>
  );
};

export { WatchRoom };
