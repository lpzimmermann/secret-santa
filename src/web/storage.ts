import type { LocalSecret } from '../shared/client';

const key = (gameId: string) => `zkss:secret:${gameId}`;
const ADMIN = (gameId: string) => `zkss:admin:${gameId}`;
const GAMES = 'zkss:games';

function read<T>(k: string): T | null {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}

function write(k: string, v: unknown) {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* storage unavailable: secrets live only for this tab */
  }
}

export interface KnownGame {
  id: string;
  name: string;
  role: 'admin' | 'player';
}

export const store = {
  // Secrets from older app versions (v1) are incompatible with the current circuits.
  secret: (gameId: string) => {
    const s = read<LocalSecret>(key(gameId));
    return s?.v === 2 ? s : null;
  },
  saveSecret: (s: LocalSecret) => write(key(s.gameId), s),
  adminToken: (gameId: string) => read<string>(ADMIN(gameId)),
  saveAdminToken: (gameId: string, token: string) => write(ADMIN(gameId), token),
  games: () => read<KnownGame[]>(GAMES) ?? [],
  remember: (g: KnownGame) => {
    const games = store.games().filter((x) => !(x.id === g.id && x.role === g.role));
    write(GAMES, [g, ...games].slice(0, 20));
  },
};
