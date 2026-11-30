import { DatabaseSync } from 'node:sqlite';
import type { Phase } from '../shared/api.js';

export interface GameRow {
  id: string;
  name: string;
  budget: string;
  note: string;
  admin_hash: string;
  salt: string;
  phase: Phase;
  round: number;
  root: string | null;
  restarts: number;
  created_at: number;
}

export interface ParticipantRow {
  game_id: string;
  idx: number;
  name: string;
  invite_hash: string;
  invite_token: string;
  identity: string | null;
  exchange_key: string | null;
  auth_hash: string | null;
}

export interface SlotRow {
  game_id: string;
  round: number;
  nullifier: string;
  r: string;
  public_key: string;
  receiver_idx: number | null;
  payload: string | null;
}

export function openDb(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS games (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      budget TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      admin_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      phase TEXT NOT NULL,
      round INTEGER NOT NULL DEFAULT 0,
      root TEXT,
      restarts INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS participants (
      game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
      idx INTEGER NOT NULL,
      name TEXT NOT NULL,
      invite_hash TEXT NOT NULL,
      invite_token TEXT NOT NULL,
      identity TEXT,
      PRIMARY KEY (game_id, idx),
      UNIQUE (game_id, identity)
    );
    CREATE TABLE IF NOT EXISTS exclusions (
      game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
      a INTEGER NOT NULL,
      b INTEGER NOT NULL,
      PRIMARY KEY (game_id, a, b)
    );
    CREATE TABLE IF NOT EXISTS key_shares (
      game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
      from_idx INTEGER NOT NULL,
      to_idx INTEGER NOT NULL,
      ciphertext TEXT NOT NULL,
      PRIMARY KEY (game_id, from_idx, to_idx)
    );
    CREATE TABLE IF NOT EXISTS slots (
      game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
      round INTEGER NOT NULL,
      nullifier TEXT NOT NULL,
      r TEXT NOT NULL,
      public_key TEXT NOT NULL,
      receiver_idx INTEGER,
      payload TEXT,
      PRIMARY KEY (game_id, round, nullifier),
      UNIQUE (game_id, round, r),
      UNIQUE (game_id, round, receiver_idx)
    );
  `);

  // Migrations for databases created before exclusions existed.
  const cols = new Set((db.prepare(`PRAGMA table_info(participants)`).all() as { name: string }[]).map((c) => c.name));
  if (!cols.has('exchange_key')) db.exec(`ALTER TABLE participants ADD COLUMN exchange_key TEXT`);
  if (!cols.has('auth_hash')) db.exec(`ALTER TABLE participants ADD COLUMN auth_hash TEXT`);

  const q = {
    insertGame: db.prepare(
      `INSERT INTO games (id, name, budget, note, admin_hash, salt, phase, round, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'registration', 0, ?)`,
    ),
    insertParticipant: db.prepare(
      `INSERT INTO participants (game_id, idx, name, invite_hash, invite_token) VALUES (?, ?, ?, ?, ?)`,
    ),
    game: db.prepare(`SELECT * FROM games WHERE id = ?`),
    participants: db.prepare(`SELECT * FROM participants WHERE game_id = ? ORDER BY idx`),
    participantByInvite: db.prepare(`SELECT * FROM participants WHERE game_id = ? AND invite_hash = ?`),
    setIdentity: db.prepare(
      `UPDATE participants SET identity = ?, exchange_key = ?, auth_hash = ?
       WHERE game_id = ? AND idx = ? AND identity IS NULL`,
    ),
    insertExclusion: db.prepare(`INSERT OR IGNORE INTO exclusions (game_id, a, b) VALUES (?, ?, ?)`),
    exclusions: db.prepare(`SELECT a, b FROM exclusions WHERE game_id = ? ORDER BY a, b`),
    upsertShare: db.prepare(
      `INSERT INTO key_shares (game_id, from_idx, to_idx, ciphertext) VALUES (?, ?, ?, ?)
       ON CONFLICT (game_id, from_idx, to_idx) DO UPDATE SET ciphertext = excluded.ciphertext`,
    ),
    shares: db.prepare(`SELECT from_idx, to_idx, ciphertext FROM key_shares WHERE game_id = ? ORDER BY from_idx, to_idx`),
    start: db.prepare(`UPDATE games SET phase = 'sending', root = ? WHERE id = ? AND phase = 'registration'`),
    setPhase: db.prepare(`UPDATE games SET phase = ? WHERE id = ?`),
    nextRound: db.prepare(
      `UPDATE games SET phase = 'sending', round = round + 1, restarts = restarts + 1 WHERE id = ? AND round = ?`,
    ),
    slots: db.prepare(`SELECT * FROM slots WHERE game_id = ? AND round = ? ORDER BY r`),
    slot: db.prepare(`SELECT * FROM slots WHERE game_id = ? AND round = ? AND nullifier = ?`),
    slotCount: db.prepare(`SELECT COUNT(*) AS n FROM slots WHERE game_id = ? AND round = ?`),
    openSlotCount: db.prepare(`SELECT COUNT(*) AS n FROM slots WHERE game_id = ? AND round = ? AND receiver_idx IS NULL`),
    slotByR: db.prepare(`SELECT 1 FROM slots WHERE game_id = ? AND round = ? AND r = ?`),
    slotOfReceiver: db.prepare(`SELECT 1 FROM slots WHERE game_id = ? AND round = ? AND receiver_idx = ?`),
    insertSlot: db.prepare(
      `INSERT INTO slots (game_id, round, nullifier, r, public_key) VALUES (?, ?, ?, ?, ?)`,
    ),
    claimSlot: db.prepare(
      `UPDATE slots SET receiver_idx = ?, payload = ?
       WHERE game_id = ? AND round = ? AND nullifier = ? AND receiver_idx IS NULL`,
    ),
  };

  const tx = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };

  return {
    raw: db,
    tx,
    insertGame: (g: Omit<GameRow, 'phase' | 'round' | 'root' | 'restarts'>) =>
      q.insertGame.run(g.id, g.name, g.budget, g.note, g.admin_hash, g.salt, g.created_at),
    insertParticipant: (p: Omit<ParticipantRow, 'identity' | 'exchange_key' | 'auth_hash'>) =>
      q.insertParticipant.run(p.game_id, p.idx, p.name, p.invite_hash, p.invite_token),
    game: (id: string) => q.game.get(id) as unknown as GameRow | undefined,
    participants: (id: string) => q.participants.all(id) as unknown as ParticipantRow[],
    participantByInvite: (id: string, hash: string) =>
      q.participantByInvite.get(id, hash) as unknown as ParticipantRow | undefined,
    setIdentity: (id: string, idx: number, identity: string, exchangeKey: string, authHash: string) =>
      Number(q.setIdentity.run(identity, exchangeKey, authHash, id, idx).changes) === 1,
    insertExclusion: (id: string, a: number, b: number) => q.insertExclusion.run(id, Math.min(a, b), Math.max(a, b)),
    exclusions: (id: string) =>
      (q.exclusions.all(id) as { a: number; b: number }[]).map((r) => [Number(r.a), Number(r.b)] as [number, number]),
    upsertShare: (id: string, from: number, to: number, ciphertext: string) => q.upsertShare.run(id, from, to, ciphertext),
    shares: (id: string) =>
      (q.shares.all(id) as { from_idx: number; to_idx: number; ciphertext: string }[]).map((r) => ({
        from: Number(r.from_idx),
        to: Number(r.to_idx),
        ciphertext: r.ciphertext,
      })),
    start: (id: string, root: string) => Number(q.start.run(root, id).changes) === 1,
    setPhase: (id: string, phase: Phase) => q.setPhase.run(phase, id),
    nextRound: (id: string, round: number) => Number(q.nextRound.run(id, round).changes) === 1,
    slots: (id: string, round: number) => q.slots.all(id, round) as unknown as SlotRow[],
    slot: (id: string, round: number, nullifier: string) =>
      q.slot.get(id, round, nullifier) as unknown as SlotRow | undefined,
    slotCount: (id: string, round: number) => Number((q.slotCount.get(id, round) as { n: number }).n),
    openSlotCount: (id: string, round: number) => Number((q.openSlotCount.get(id, round) as { n: number }).n),
    rTaken: (id: string, round: number, r: string) => q.slotByR.get(id, round, r) !== undefined,
    receiverHasSlot: (id: string, round: number, idx: number) => q.slotOfReceiver.get(id, round, idx) !== undefined,
    insertSlot: (id: string, round: number, nullifier: string, r: string, publicKey: string) =>
      q.insertSlot.run(id, round, nullifier, r, publicKey),
    claimSlot: (id: string, round: number, nullifier: string, receiverIdx: number, payload: string) =>
      Number(q.claimSlot.run(receiverIdx, payload, id, round, nullifier).changes) === 1,
  };
}

export type Db = ReturnType<typeof openDb>;
