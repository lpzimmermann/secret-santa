import { DatabaseSync } from 'node:sqlite';

export interface GameRow {
  id: string;
  name: string;
  budget: string;
  note: string;
  admin_hash: string;
  created_at: number;
}

export interface PersonRow {
  game_id: string;
  idx: number;
  name: string;
  token: string;
  receiver_idx: number;
  seen_at: number | null;
}

export function openDb(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS simple_games (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      budget TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      admin_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS simple_people (
      game_id TEXT NOT NULL REFERENCES simple_games(id) ON DELETE CASCADE,
      idx INTEGER NOT NULL,
      name TEXT NOT NULL,
      token TEXT NOT NULL UNIQUE,
      receiver_idx INTEGER NOT NULL,
      seen_at INTEGER,
      PRIMARY KEY (game_id, idx)
    );
    CREATE TABLE IF NOT EXISTS simple_exclusions (
      game_id TEXT NOT NULL REFERENCES simple_games(id) ON DELETE CASCADE,
      a INTEGER NOT NULL,
      b INTEGER NOT NULL,
      PRIMARY KEY (game_id, a, b)
    );
  `);

  const q = {
    insertGame: db.prepare(`INSERT INTO simple_games (id, name, budget, note, admin_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)`),
    insertPerson: db.prepare(`INSERT INTO simple_people (game_id, idx, name, token, receiver_idx) VALUES (?, ?, ?, ?, ?)`),
    insertExclusion: db.prepare(`INSERT OR IGNORE INTO simple_exclusions (game_id, a, b) VALUES (?, ?, ?)`),
    game: db.prepare(`SELECT * FROM simple_games WHERE id = ?`),
    people: db.prepare(`SELECT * FROM simple_people WHERE game_id = ? ORDER BY idx`),
    person: db.prepare(`SELECT * FROM simple_people WHERE game_id = ? AND token = ?`),
    exclusions: db.prepare(`SELECT a, b FROM simple_exclusions WHERE game_id = ? ORDER BY a, b`),
    markSeen: db.prepare(`UPDATE simple_people SET seen_at = ? WHERE game_id = ? AND idx = ? AND seen_at IS NULL`),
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
    tx,
    insertGame: (g: GameRow) => q.insertGame.run(g.id, g.name, g.budget, g.note, g.admin_hash, g.created_at),
    insertPerson: (p: Omit<PersonRow, 'seen_at'>) => q.insertPerson.run(p.game_id, p.idx, p.name, p.token, p.receiver_idx),
    insertExclusion: (id: string, a: number, b: number) => q.insertExclusion.run(id, a, b),
    game: (id: string) => q.game.get(id) as unknown as GameRow | undefined,
    people: (id: string) => q.people.all(id) as unknown as PersonRow[],
    person: (id: string, token: string) => q.person.get(id, token) as unknown as PersonRow | undefined,
    exclusions: (id: string) =>
      (q.exclusions.all(id) as { a: number; b: number }[]).map((r) => [Number(r.a), Number(r.b)] as [number, number]),
    markSeen: (id: string, idx: number) => q.markSeen.run(Date.now(), id, idx),
  };
}

export type Db = ReturnType<typeof openDb>;
