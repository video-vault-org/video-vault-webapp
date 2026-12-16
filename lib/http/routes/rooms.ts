import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { VideoService } from '@/service/VideoService';
import { currentUser } from '../middleware';
import { HttpError } from '../errors';
import { Type, object, id, text, errorResponses } from '../validation';

interface Room {
  videoId: string;
  members: Map<string, { name: string; seen: number }>;
  listeners: Set<() => void>;
  revision: number;
  position: number;
  playing: boolean;
  changed: number;
}

const playback = object({ position: Type.Number({ minimum: 0, maximum: 31536000 }), playing: Type.Boolean() });
const uuid = Type.String({ pattern: '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' });
const state = object({ roomId: uuid, revision: Type.Integer(), position: Type.Number(), playing: Type.Boolean(), members: Type.Array(text) });

const notify = function (room: Room) {
  room.revision++;
  for (const resolve of room.listeners) resolve();
};

/** One process owns the short-lived rooms. Room identifiers stay out of request URLs and access logs. */
const roomRoutes = function (app: FastifyInstance, videos: VideoService): void {
  const router = app.withTypeProvider<TypeBoxTypeProvider>();
  const rooms = new Map<string, Room>();

  const prune = function () {
    const cutoff = Date.now() - 60_000;
    for (const [key, room] of rooms) {
      const size = room.members.size;
      for (const [member, value] of room.members) if (value.seen <= cutoff) room.members.delete(member);
      if (!room.members.size) rooms.delete(key);
      if (size !== room.members.size) notify(room);
    }
  };

  const timer = setInterval(prune, 15_000).unref();

  app.addHook('onClose', async () => {
    clearInterval(timer);
    for (const room of rooms.values()) notify(room);
    rooms.clear();
  });

  /** POST /api/room — Authenticated viewers create a room, join by link or control shared playback. */
  router.post(
    '/room',
    {
      schema: {
        body: object({ videoId: id, clientId: uuid, roomId: Type.Optional(uuid), playback: Type.Optional(playback), revision: Type.Optional(Type.Integer({ minimum: 0 })), leave: Type.Optional(Type.Boolean()) }),
        response: { 200: state, 204: Type.Null(), ...errorResponses }
      }
    },
    async (request, reply) => {
      const { videoId, clientId, roomId, playback: update, revision, leave } = request.body;
      const user = currentUser(request);
      const member = user.userId + ':' + clientId;
      const key = roomId ?? randomUUID();
      if (!roomId || !rooms.get(key)?.members.has(member)) {
        if (leave) return reply.code(204).send(null);
        const video = await videos.findVideo({ videoId });
        if (!video || video.deleted) throw new HttpError(404, 'Video not found');
      }
      const now = Date.now();
      if (!roomId) {
        prune();
        if (rooms.size >= 256) throw new HttpError(429, 'Too many rooms');
        rooms.set(key, { videoId, revision: 0, playing: false, position: 0, changed: now, members: new Map(), listeners: new Set() });
      }
      const room = rooms.get(key);
      if (!room || room.videoId !== videoId) throw new HttpError(404, 'Room not found');
      if (leave) {
        room.members.delete(member);
        if (!room.members.size) rooms.delete(key);
        notify(room);
        return reply.code(204).send(null);
      }
      const joining = !room.members.has(member);
      // A late control or polling request must not bring a departed participant back.
      if (joining && roomId && (update || revision !== undefined)) throw new HttpError(404, 'Participant not found');
      if (joining && room.members.size >= 100) throw new HttpError(429, 'Room full');
      room.members.set(member, { name: user.displayName, seen: now });
      if (update) {
        room.position = update.position;
        room.playing = update.playing;
        room.changed = now;
      }
      if (joining || update) notify(room);
      else if (revision === room.revision) {
        // Hold one normal, authenticated response until state changes or the next presence refresh.
        if (room.listeners.size >= 128) throw new HttpError(429, 'Too many listeners');
        await new Promise<void>((resolve) => {
          const finish = function () {
            clearTimeout(timeout);
            room.listeners.delete(finish);
            reply.raw.off('close', finish);
            resolve();
          };

          const timeout = setTimeout(finish, 12_000);
          reply.raw.once('close', finish);
          room.listeners.add(finish);
        });
      }
      return { roomId: key, revision: room.revision, position: room.position + (room.playing ? Math.max(0, Date.now() - room.changed) / 1000 : 0), playing: room.playing, members: [...room.members.values()].map(({ name }) => name) };
    }
  );
};

export { roomRoutes };
