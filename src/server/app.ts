import Fastify, { type FastifyReply } from 'fastify';
import fastifyStatic from '@fastify/static';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { AdminView, CreateGameRequest, CreateGameResponse, GameInfo, MeView } from '../shared/api.js';
import { MAX_PARTICIPANTS, MIN_PARTICIPANTS, drawAssignment, type ExclusionPair } from '../shared/draw.js';
import type { Db, GameRow } from './db.js';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const token = (bytes = 18) => randomBytes(bytes).toString('base64url');

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

function str(v: unknown, field: string, max: number, required = true): string {
  if ((v === undefined || v === null) && !required) return '';
  if (typeof v !== 'string') return fail(400, `${field} fehlt`);
  const s = v.trim();
  if (required && !s) return fail(400, `${field} fehlt`);
  if (s.length > max) return fail(400, `${field} ist zu lang`);
  return s;
}

/** Turns groups of names ("Anna, Ben") into symmetric index pairs. */
function parseExclusions(groups: unknown, names: string[]): ExclusionPair[] {
  if (groups === undefined || groups === null) return [];
  if (!Array.isArray(groups) || groups.length > 200) return fail(400, 'Ausschlüsse ungültig');
  const index = new Map(names.map((n, i) => [n.toLowerCase(), i]));
  const pairs = new Map<string, ExclusionPair>();
  for (const group of groups) {
    if (!Array.isArray(group)) fail(400, 'Ausschlüsse ungültig');
    const members = [
      ...new Set(
        (group as unknown[]).map((n) => {
          const name = str(n, 'Ausschluss', 60);
          return index.get(name.toLowerCase()) ?? fail(400, `„${name}“ steht nicht in der Teilnehmerliste`);
        }),
      ),
    ];
    if (members.length < 2) fail(400, 'Ein Ausschluss braucht mindestens zwei Personen');
    for (const a of members) for (const b of members) if (a < b) pairs.set(`${a}:${b}`, [a, b]);
  }
  return [...pairs.values()];
}

export interface AppOptions {
  db: Db;
  staticDir?: string;
  logger?: boolean;
}

export async function buildApp({ db, staticDir, logger = false }: AppOptions) {
  const app = Fastify({ logger, bodyLimit: 64 * 1024 });

  app.setErrorHandler((err: unknown, _req, reply: FastifyReply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message });
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode && e.statusCode < 500) return reply.status(e.statusCode).send({ error: e.message ?? 'Fehler' });
    app.log.error(err);
    return reply.status(500).send({ error: 'Interner Fehler' });
  });

  const loadGame = (id: string): GameRow => db.game(id) ?? fail(404, 'Runde nicht gefunden');
  const info = (g: GameRow): GameInfo => ({ id: g.id, name: g.name, budget: g.budget, note: g.note });

  app.post<{ Body: CreateGameRequest }>('/api/games', async (req): Promise<CreateGameResponse> => {
    const body = req.body ?? ({} as CreateGameRequest);
    const name = str(body.name, 'Name', 100);
    if (!Array.isArray(body.participants)) fail(400, 'Teilnehmende fehlen');
    const names = body.participants.map((p) => str(p, 'Teilnehmername', 60));
    if (names.length < MIN_PARTICIPANTS) fail(400, `Mindestens ${MIN_PARTICIPANTS} Personen`);
    if (names.length > MAX_PARTICIPANTS) fail(400, `Höchstens ${MAX_PARTICIPANTS} Personen`);
    if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) fail(400, 'Namen müssen eindeutig sein');
    const exclusions = parseExclusions(body.exclusions, names);
    const assignment = drawAssignment(names.length, exclusions) ?? fail(400, 'Mit diesen Ausschlüssen geht die Auslosung nicht auf');

    const id = token(9);
    const adminToken = token(24);
    db.tx(() => {
      db.insertGame({
        id,
        name,
        budget: str(body.budget, 'Budget', 50, false),
        note: str(body.note, 'Hinweis', 1000, false),
        admin_hash: sha256(adminToken),
        created_at: Date.now(),
      });
      names.forEach((n, idx) => db.insertPerson({ game_id: id, idx, name: n, token: token(), receiver_idx: assignment[idx] }));
      for (const [a, b] of exclusions) db.insertExclusion(id, a, b);
    });
    return { id, adminToken };
  });

  // Organiser view: personal links and who has looked. Never the assignment itself.
  app.get<{ Params: { id: string } }>('/api/games/:id/admin', async (req): Promise<AdminView> => {
    const game = loadGame(req.params.id);
    const t = req.headers['x-admin-token'];
    if (typeof t !== 'string' || !safeEqual(sha256(t), game.admin_hash)) fail(403, 'Kein Zugriff');
    const people = db.people(game.id);
    const name = (i: number) => people.find((p) => p.idx === i)!.name;
    return {
      ...info(game),
      people: people.map((p) => ({ idx: p.idx, name: p.name, token: p.token, seen: p.seen_at !== null })),
      exclusions: db.exclusions(game.id).map(([a, b]) => [name(a), name(b)]),
    };
  });

  const me = (gameId: string, t: unknown) => {
    const game = loadGame(gameId);
    if (typeof t !== 'string' || !t) return fail(403, 'Ungültiger Link');
    const person = db.person(game.id, t) ?? fail(403, 'Ungültiger Link');
    return { game, person };
  };

  app.get<{ Params: { id: string } }>('/api/games/:id/me', async (req): Promise<MeView> => {
    const { game, person } = me(req.params.id, req.headers['x-token']);
    const seen = person.seen_at !== null;
    const receiver = seen ? db.people(game.id).find((p) => p.idx === person.receiver_idx)!.name : undefined;
    return { ...info(game), you: person.name, seen, receiver };
  });

  app.post<{ Params: { id: string } }>('/api/games/:id/reveal', async (req): Promise<MeView> => {
    const { game, person } = me(req.params.id, req.headers['x-token']);
    db.markSeen(game.id, person.idx);
    const receiver = db.people(game.id).find((p) => p.idx === person.receiver_idx)!.name;
    return { ...info(game), you: person.name, seen: true, receiver };
  });

  app.get('/api/health', async () => ({ ok: true }));

  if (staticDir && existsSync(staticDir)) {
    await app.register(fastifyStatic, { root: staticDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'Nicht gefunden' });
      return reply.sendFile('index.html');
    });
  }

  app.addHook('onSend', async (_req, reply) => {
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
  });

  return app;
}
