import Fastify, { LogController, type FastifyReply } from 'fastify';
import fastifyStatic from '@fastify/static';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import type {
  ApiError,
  CreateGameRequest,
  CreateGameResponse,
  DeadlockRequest,
  GameState,
  JoinRequest,
  JoinResponse,
  ReceiverRequest,
  SenderRequest,
  ShareRequest,
} from '../shared/api.js';
import {
  DEADLOCK_PAYLOAD_HASH,
  MAX_EXCLUSIONS,
  MAX_PARTICIPANTS,
  MIN_PARTICIPANTS,
  assignmentExists,
  base64ToBytes,
  buildTree,
  estimateSuccessRate,
  eventIdOf,
  excludedFor,
  type ExclusionPair,
  fromHex,
  isFieldHex,
  randomField,
  receiverPublicInputs,
  senderPublicInputs,
  sha256ToField,
  toHex,
  treeRoot,
} from '../shared/protocol.js';
import type { Db, GameRow } from './db.js';
import { hasher, verify } from './zk.js';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const token = () => randomBytes(24).toString('base64url');

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: ApiError['code'],
  ) {
    super(message);
  }
}

const fail = (status: number, message: string, code?: ApiError['code']): never => {
  throw new HttpError(status, message, code);
};

function str(v: unknown, field: string, max: number, required = true): string {
  if (v === undefined && !required) return '';
  if (typeof v !== 'string') return fail(400, `${field} fehlt`, 'invalid');
  const s = v.trim();
  if (required && s.length === 0) return fail(400, `${field} fehlt`, 'invalid');
  if (s.length > max) return fail(400, `${field} ist zu lang`, 'invalid');
  return s;
}

function field(v: unknown, name: string): string {
  if (!isFieldHex(v)) return fail(400, `${name} ist kein gültiges Feldelement`, 'invalid');
  return toHex(fromHex(v));
}

function int(v: unknown, name: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) return fail(400, `${name} ungültig`, 'invalid');
  return v;
}

function base64(v: unknown, name: string, max: number): string {
  const s = str(v, name, max);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s)) fail(400, `${name} ungültig`, 'invalid');
  return s;
}

/** Turns groups of names ("Anna, Ben") into symmetric index pairs and validates them. */
function parseExclusions(groups: unknown, names: string[]): ExclusionPair[] {
  if (groups === undefined) return [];
  if (!Array.isArray(groups) || groups.length > 200) return fail(400, 'Ausschlüsse ungültig', 'invalid');
  const index = new Map(names.map((n, i) => [n.toLowerCase(), i]));
  const pairs = new Map<string, ExclusionPair>();
  for (const group of groups) {
    if (!Array.isArray(group)) fail(400, 'Ausschlüsse ungültig', 'invalid');
    const members = [...new Set((group as unknown[]).map((n) => {
      const name = str(n, 'Ausschluss', 60);
      return index.get(name.toLowerCase()) ?? fail(400, `Ausschluss: „${name}“ ist nicht in der Teilnehmerliste`, 'invalid');
    }))];
    if (members.length < 2) fail(400, 'Ein Ausschluss braucht mindestens zwei Personen', 'invalid');
    for (const a of members) for (const b of members) if (a < b) pairs.set(`${a}:${b}`, [a, b]);
  }
  const result = [...pairs.values()];
  names.forEach((n, i) => {
    if (excludedFor(result, i).length > MAX_EXCLUSIONS) fail(400, `${n} hat mehr als ${MAX_EXCLUSIONS} Ausschlüsse`, 'invalid');
  });
  return result;
}

export interface AppOptions {
  db: Db;
  staticDir?: string;
  crsDir?: string;
  logger?: boolean;
}

export async function buildApp({ db, staticDir, crsDir, logger = false }: AppOptions) {
  // Request logging is disabled on purpose: logging IPs next to sender submissions
  // would let the operator link senders to participants (the relayer must stay blind).
  const app = Fastify({
    logger,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 256 * 1024,
  });

  app.setErrorHandler((err: unknown, _req, reply: FastifyReply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message, code: err.code });
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode && e.statusCode < 500) return reply.status(e.statusCode).send({ error: e.message ?? 'Fehler' });
    app.log.error(err);
    return reply.status(500).send({ error: 'Interner Fehler' });
  });

  const loadGame = (id: string): GameRow => db.game(id) ?? fail(404, 'Spiel nicht gefunden');

  /** Identity commitments excluded for a receiver, as public inputs of the receiver circuit. */
  function excludedIdentities(gameId: string, idx: number): bigint[] {
    const participants = db.participants(gameId);
    return excludedFor(db.exclusions(gameId), idx).map((j) => fromHex(participants.find((p) => p.idx === j)!.identity!));
  }

  async function publicState(game: GameRow): Promise<GameState> {
    const participants = db.participants(game.id);
    const slots = game.phase === 'registration' ? [] : db.slots(game.id, game.round);
    const withSanta = new Set(slots.map((s) => s.receiver_idx).filter((x) => x !== null));
    return {
      id: game.id,
      name: game.name,
      budget: game.budget,
      note: game.note,
      phase: game.phase,
      round: game.round,
      salt: game.salt,
      eventId: toHex(await eventIdOf(hasher, fromHex(game.salt), game.round)),
      root: game.root,
      restarts: game.restarts,
      exclusions: db.exclusions(game.id),
      keyShares: db.shares(game.id),
      participants: participants.map((p) => ({
        idx: p.idx,
        name: p.name,
        identity: p.identity,
        hasSanta: withSanta.has(p.idx),
        exchangeKey: p.exchange_key,
      })),
      slots: slots.map((s) => ({
        nullifier: s.nullifier,
        r: s.r,
        publicKey: s.public_key,
        receiverIdx: s.receiver_idx,
        payload: s.payload,
      })),
    };
  }

  function requireAdmin(game: GameRow, header: unknown) {
    if (typeof header !== 'string' || !safeEqual(sha256(header), game.admin_hash)) fail(403, 'Kein Admin-Zugriff');
  }

  // ---------------------------------------------------------------------------
  // Setup (Algorithm 1): the lead participant creates the game and the participant list.
  // ---------------------------------------------------------------------------
  app.post<{ Body: CreateGameRequest }>('/api/games', async (req): Promise<CreateGameResponse> => {
    const body = req.body ?? ({} as CreateGameRequest);
    const name = str(body.name, 'Name', 100);
    const budget = str(body.budget, 'Budget', 50, false);
    const note = str(body.note, 'Notiz', 1000, false);
    if (!Array.isArray(body.participants)) fail(400, 'Teilnehmerliste fehlt', 'invalid');
    const names = body.participants.map((p, i) => str(p, `Teilnehmer ${i + 1}`, 60));
    if (names.length < MIN_PARTICIPANTS) fail(400, `Mindestens ${MIN_PARTICIPANTS} Teilnehmer nötig`, 'invalid');
    if (names.length > MAX_PARTICIPANTS) fail(400, `Höchstens ${MAX_PARTICIPANTS} Teilnehmer möglich`, 'invalid');
    if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) fail(400, 'Namen müssen eindeutig sein', 'invalid');
    const pairs = parseExclusions(body.exclusions, names);
    if (!assignmentExists(names.length, pairs)) {
      fail(400, 'Mit diesen Ausschlüssen gibt es keine gültige Verteilung – bitte weniger Ausschlüsse oder mehr Personen', 'invalid');
    }
    const successRate = estimateSuccessRate(names.length, pairs);

    const id = randomBytes(9).toString('base64url');
    const adminToken = token();
    const invites = names.map((n, idx) => ({ idx, name: n, token: token(), joined: false }));
    db.tx(() => {
      db.insertGame({
        id,
        name,
        budget,
        note,
        admin_hash: sha256(adminToken),
        salt: toHex(randomField()),
        created_at: Date.now(),
      });
      for (const inv of invites) {
        db.insertParticipant({ game_id: id, idx: inv.idx, name: inv.name, invite_hash: sha256(inv.token), invite_token: inv.token });
      }
      for (const [a, b] of pairs) db.insertExclusion(id, a, b);
    });
    return { id, adminToken, invites, successRate };
  });

  app.get<{ Params: { id: string } }>('/api/games/:id', async (req) => publicState(loadGame(req.params.id)));

  app.get<{ Params: { id: string } }>('/api/games/:id/admin', async (req) => {
    const game = loadGame(req.params.id);
    requireAdmin(game, req.headers['x-admin-token']);
    return {
      invites: db.participants(game.id).map((p) => ({
        idx: p.idx,
        name: p.name,
        token: p.invite_token,
        joined: p.identity !== null,
      })),
    };
  });

  // Registration: each participant publishes their identity commitment via a personal invite.
  app.post<{ Params: { id: string }; Body: JoinRequest }>('/api/games/:id/join', async (req): Promise<JoinResponse> => {
    const game = loadGame(req.params.id);
    if (game.phase !== 'registration') fail(409, 'Die Anmeldung ist bereits geschlossen', 'phase');
    const inviteToken = str(req.body?.inviteToken, 'Einladung', 100);
    const identity = field(req.body?.identity, 'identity');
    const exchangeKey = base64(req.body?.exchangeKey, 'exchangeKey', 1000);
    const p = db.participantByInvite(game.id, sha256(inviteToken)) ?? fail(403, 'Ungültige Einladung');
    if (p.identity !== null) fail(409, 'Diese Einladung wurde bereits verwendet', 'invalid');
    if (db.participants(game.id).some((x) => x.identity === identity)) fail(409, 'Identität bereits registriert', 'invalid');
    const participantToken = token();
    if (!db.setIdentity(game.id, p.idx, identity, exchangeKey, sha256(participantToken))) {
      fail(409, 'Diese Einladung wurde bereits verwendet', 'invalid');
    }
    return { idx: p.idx, name: p.name, participantToken };
  });

  // Partner-key exchange: a participant leaves their partner key k, encrypted to an excluded
  // partner's exchange key. The server cannot read it; the recipient checks H(1, k) == identity.
  app.post<{ Params: { id: string }; Body: ShareRequest }>('/api/games/:id/shares', async (req) => {
    const game = loadGame(req.params.id);
    const b = req.body ?? ({} as ShareRequest);
    const from = int(b.from, 'from');
    const to = int(b.to, 'to');
    const ciphertext = base64(b.ciphertext, 'ciphertext', 1000);
    const authToken = str(b.participantToken, 'participantToken', 100);
    if (game.phase === 'done') fail(409, 'Spiel ist beendet', 'phase');
    const participants = db.participants(game.id);
    const sender = participants.find((p) => p.idx === from) ?? fail(400, 'Unbekannter Teilnehmer');
    if (!sender.auth_hash || !safeEqual(sha256(authToken), sender.auth_hash)) fail(403, 'Nicht berechtigt');
    if (!excludedFor(db.exclusions(game.id), from).includes(to)) fail(400, 'Kein Ausschluss zwischen diesen Personen', 'invalid');
    if (!participants.find((p) => p.idx === to)?.identity) fail(409, 'Partner ist noch nicht beigetreten', 'phase');
    db.upsertShare(game.id, from, to, ciphertext);
    return { ok: true };
  });

  // Lead closes the registration: the participants Merkle root gets frozen.
  app.post<{ Params: { id: string } }>('/api/games/:id/start', async (req) => {
    const game = loadGame(req.params.id);
    requireAdmin(game, req.headers['x-admin-token']);
    if (game.phase !== 'registration') fail(409, 'Spiel läuft bereits', 'phase');
    const participants = db.participants(game.id);
    const missing = participants.filter((p) => p.identity === null).map((p) => p.name);
    if (missing.length) fail(409, `Noch nicht beigetreten: ${missing.join(', ')}`, 'phase');
    const levels = await buildTree(hasher, participants.map((p) => fromHex(p.identity!)));
    if (!db.start(game.id, toHex(treeRoot(levels)))) fail(409, 'Spiel läuft bereits', 'phase');
    return publicState(loadGame(game.id));
  });

  // ---------------------------------------------------------------------------
  // Gift sender determination (Algorithm 3). This endpoint is the "relayer":
  // it is unauthenticated and must not be able to tell who submitted a slot.
  // ---------------------------------------------------------------------------
  app.post<{ Params: { id: string }; Body: SenderRequest }>('/api/games/:id/senders', async (req) => {
    const game = loadGame(req.params.id);
    const b = req.body ?? ({} as SenderRequest);
    const round = int(b.round, 'round');
    const r = field(b.r, 'r');
    const nullifier = field(b.nullifier, 'nullifier');
    const publicKey = str(b.publicKey, 'publicKey', 2000);
    const proof = str(b.proof, 'proof', 100_000);
    if (game.phase !== 'sending') fail(409, 'Gerade werden keine Lose angenommen', 'phase');
    if (round !== game.round) fail(409, 'Veraltete Runde', 'round');

    let keyBytes: Uint8Array;
    try {
      keyBytes = base64ToBytes(publicKey);
    } catch {
      return fail(400, 'publicKey ungültig', 'invalid');
    }
    if (toHex(await sha256ToField(keyBytes)) !== r) fail(400, 'r passt nicht zum öffentlichen Schlüssel', 'invalid');
    if (db.slot(game.id, round, nullifier)) fail(409, 'Nullifier bereits verwendet (schon teilgenommen)', 'invalid');
    if (db.rTaken(game.id, round, r)) fail(409, 'Diese Zufallszahl wurde bereits verwendet', 'invalid');

    const eventId = await eventIdOf(hasher, fromHex(game.salt), round);
    const ok = await verify(
      'sender',
      proof,
      senderPublicInputs({ root: fromHex(game.root!), eventId, r: fromHex(r), nullifier: fromHex(nullifier) }),
    );
    if (!ok) fail(400, 'Ungültiger Beweis', 'invalid');

    db.tx(() => {
      const g = db.game(game.id)!;
      if (g.phase !== 'sending' || g.round !== round) fail(409, 'Veraltete Runde', 'round');
      if (db.slot(game.id, round, nullifier) || db.rTaken(game.id, round, r)) fail(409, 'Bereits verwendet', 'invalid');
      db.insertSlot(game.id, round, nullifier, r, publicKey);
      if (db.slotCount(game.id, round) === db.participants(game.id).length) db.setPhase(game.id, 'receiving');
    });
    return { ok: true };
  });

  // ---------------------------------------------------------------------------
  // Gift receiver disclosure (Algorithm 4).
  // ---------------------------------------------------------------------------
  app.post<{ Params: { id: string }; Body: ReceiverRequest }>('/api/games/:id/receivers', async (req) => {
    const game = loadGame(req.params.id);
    const b = req.body ?? ({} as ReceiverRequest);
    const round = int(b.round, 'round');
    const receiverIdx = int(b.receiverIdx, 'receiverIdx');
    const nullifier = field(b.nullifier, 'nullifier');
    const payload = str(b.payload, 'payload', 20_000);
    const proof = str(b.proof, 'proof', 100_000);
    if (game.phase !== 'receiving') fail(409, 'Gerade wird nicht gezogen', 'phase');
    if (round !== game.round) fail(409, 'Veraltete Runde', 'round');
    const receiver = db.participants(game.id).find((p) => p.idx === receiverIdx) ?? fail(400, 'Unbekannter Teilnehmer');
    if (db.receiverHasSlot(game.id, round, receiverIdx)) fail(409, 'Du hast bereits gezogen', 'invalid');
    const slot = db.slot(game.id, round, nullifier) ?? fail(404, 'Los nicht gefunden');
    if (slot.receiver_idx !== null) fail(409, 'Dieses Los wurde gerade von jemand anderem gezogen', 'slot_taken');

    const eventId = await eventIdOf(hasher, fromHex(game.salt), round);
    const ok = await verify(
      'receiver',
      proof,
      receiverPublicInputs({
        receiverId: fromHex(receiver.identity!),
        eventId,
        senderNullifier: fromHex(nullifier),
        payloadHash: await sha256ToField(payload),
        mode: 0,
        excludedIds: excludedIdentities(game.id, receiverIdx),
      }),
    );
    if (!ok) fail(400, 'Ungültiger Beweis', 'invalid');

    db.tx(() => {
      const g = db.game(game.id)!;
      if (g.phase !== 'receiving' || g.round !== round) fail(409, 'Veraltete Runde', 'round');
      if (db.receiverHasSlot(game.id, round, receiverIdx)) fail(409, 'Du hast bereits gezogen', 'invalid');
      // Collision handling from the paper: if two receivers pick the same sender, one fails and retries.
      if (!db.claimSlot(game.id, round, nullifier, receiverIdx, payload)) {
        fail(409, 'Dieses Los wurde gerade von jemand anderem gezogen', 'slot_taken');
      }
      if (db.openSlotCount(game.id, round) === 0) db.setPhase(game.id, 'done');
    });
    return { ok: true };
  });

  // End-game deadlock: every remaining slot is forbidden for this receiver (their own or an
  // excluded partner's). They prove that for each open slot (mode = 1) and the round restarts.
  app.post<{ Params: { id: string }; Body: DeadlockRequest }>('/api/games/:id/deadlock', async (req) => {
    const game = loadGame(req.params.id);
    const b = req.body ?? ({} as DeadlockRequest);
    const round = int(b.round, 'round');
    const receiverIdx = int(b.receiverIdx, 'receiverIdx');
    if (!Array.isArray(b.proofs) || b.proofs.length === 0 || b.proofs.length > MAX_EXCLUSIONS + 1) {
      fail(400, 'proofs ungültig', 'invalid');
    }
    const proofs = b.proofs.map((p) => ({ nullifier: field(p?.nullifier, 'nullifier'), proof: str(p?.proof, 'proof', 100_000) }));
    if (game.phase !== 'receiving') fail(409, 'Gerade wird nicht gezogen', 'phase');
    if (round !== game.round) fail(409, 'Veraltete Runde', 'round');
    const receiver = db.participants(game.id).find((p) => p.idx === receiverIdx) ?? fail(400, 'Unbekannter Teilnehmer');
    if (db.receiverHasSlot(game.id, round, receiverIdx)) fail(409, 'Du hast bereits gezogen', 'invalid');
    const open = db.slots(game.id, round).filter((s) => s.receiver_idx === null).map((s) => s.nullifier).sort();
    const claimed = [...new Set(proofs.map((p) => p.nullifier))].sort();
    if (open.join() !== claimed.join()) fail(409, 'Kein Patt: es sind noch andere Lose frei', 'invalid');

    const eventId = await eventIdOf(hasher, fromHex(game.salt), round);
    const excludedIds = excludedIdentities(game.id, receiverIdx);
    for (const p of proofs) {
      const ok = await verify(
        'receiver',
        p.proof,
        receiverPublicInputs({
          receiverId: fromHex(receiver.identity!),
          eventId,
          senderNullifier: fromHex(p.nullifier),
          payloadHash: DEADLOCK_PAYLOAD_HASH,
          mode: 1,
          excludedIds,
        }),
      );
      if (!ok) fail(400, 'Ungültiger Beweis', 'invalid');
    }
    if (!db.nextRound(game.id, round)) fail(409, 'Veraltete Runde', 'round');
    return publicState(loadGame(game.id));
  });

  app.get('/api/health', async () => ({ ok: true }));

  if (crsDir && existsSync(crsDir)) {
    // Public proving parameters for the browser prover.
    await app.register(fastifyStatic, {
      root: crsDir,
      prefix: '/crs/',
      decorateReply: false,
      immutable: true,
      maxAge: '365d',
      allowedPath: (p) => p === '/bn254_g1.dat' || p === '/bn254_g2.dat',
    });
  }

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
