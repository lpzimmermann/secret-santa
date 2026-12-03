export interface CreateGameRequest {
  name: string;
  participants: string[];
  /** Groups of names that must not draw each other (e.g. [["Anna", "Ben"]]). */
  exclusions?: string[][];
  budget?: string;
  note?: string;
}

export interface PersonLink {
  idx: number;
  name: string;
  token: string;
  /** Has opened their link and looked at their draw. */
  seen: boolean;
}

export interface CreateGameResponse {
  id: string;
  adminToken: string;
}

export interface GameInfo {
  id: string;
  name: string;
  budget: string;
  note: string;
}

export interface AdminView extends GameInfo {
  people: PersonLink[];
  /** Pairs of names that do not draw each other. */
  exclusions: [string, string][];
}

export interface MeView extends GameInfo {
  /** Name of the person this link belongs to. */
  you: string;
  /** Only present once revealed. */
  receiver?: string;
  seen: boolean;
}

export interface ApiError {
  error: string;
}

export async function api<T>(
  path: string,
  opts: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers: { ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...opts.headers },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new Error('Server nicht erreichbar – bitte Verbindung prüfen');
  }
  const data = (await res.json().catch(() => ({}))) as T & Partial<ApiError>;
  if (!res.ok) throw new Error(data.error ?? `Fehler ${res.status}`);
  return data;
}
