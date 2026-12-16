interface VideoLink {
  videoId: string;
  startAt?: number;
  roomId?: string;
}

const parseVideoLink = function (hash: string): VideoLink | null {
  const match = /^#\/video\/([A-Za-z0-9_-]{1,128})(?:\?([^#]*))?$/.exec(hash);
  if (!match) return null;
  const query = new URLSearchParams(match[2]);
  const result: VideoLink = { videoId: match[1] };
  const time = query.get('t'),
    room = query.get('room');
  if (time !== null) {
    if (!/^\d{1,8}$/.test(time)) return null;
    result.startAt = Number(time);
  }
  if (room !== null) {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(room)) return null;
    result.roomId = room;
  }
  return result;
};

const videoLink = function ({ videoId, startAt, roomId }: VideoLink) {
  const query = new URLSearchParams();
  if (startAt !== undefined) query.set('t', String(Math.floor(startAt)));
  if (roomId) query.set('room', roomId);
  return location.origin + '/#/video/' + videoId + (query.size ? '?' + query.toString() : '');
};

const clock = function (value: number) {
  const seconds = Math.floor(value);
  const fields = [Math.floor(seconds / 60) % 60, seconds % 60];
  if (seconds >= 3600) fields.unshift(Math.floor(seconds / 3600));
  return fields.map((part) => String(part).padStart(2, '0')).join(':');
};

// Avoid interpreting fragments of dates, ratios, URLs or invalid timestamps as seek targets.
const timePattern = /(?<![\p{L}\d:/])(?:(\d{1,3}):)?([0-5]?\d):([0-5]\d)(?![\p{L}\d:])/gu;

const timestamps = function (text: string) {
  return Array.from(text.matchAll(timePattern), (m) => ({
    time: Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]),
    label: m[0],
    index: m.index
  }));
};

const chapters = function (description: string, duration: number) {
  const result = new Map<number, string>();
  for (const line of description.split(/\r?\n/)) {
    const entry = timestamps(line)[0];
    if (!entry || entry.time >= duration) continue;
    const name = (line.slice(0, entry.index) + line.slice(entry.index + entry.label.length)).replace(
      /^[\s[\]()–—:-]+|[\s[\]()–—:-]+$/g,
      ''
    );
    if (name) result.set(entry.time, name);
  }
  return [...result.entries()].sort(([a], [b]) => a - b);
};

export { parseVideoLink, videoLink, chapters, timestamps, clock };
