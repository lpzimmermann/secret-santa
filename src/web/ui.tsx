import { useState, type ReactNode } from 'react';

export const navigate = (path: string) => {
  location.hash = path;
  scrollTo(0, 0);
};

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function personUrl(gameId: string, token: string) {
  return `${location.origin}${location.pathname}#/g/${encodeURIComponent(gameId)}/p/${encodeURIComponent(token)}`;
}

export function adminUrl(gameId: string, token: string) {
  return `${location.origin}${location.pathname}#/g/${encodeURIComponent(gameId)}/admin/${encodeURIComponent(token)}`;
}

/** Games this browser created (so the organiser finds the admin page again). */
export interface KnownGame {
  id: string;
  name: string;
  adminToken: string;
}

const KEY = 'wichteln:games';

export const known = {
  list(): KnownGame[] {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? '[]') as KnownGame[];
    } catch {
      return [];
    }
  },
  add(g: KnownGame) {
    try {
      localStorage.setItem(KEY, JSON.stringify([g, ...known.list().filter((x) => x.id !== g.id)].slice(0, 20)));
    } catch {
      /* storage unavailable */
    }
  },
};

export function CopyButton({ text, label = 'Kopieren' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn small ghost"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          prompt('Zum Kopieren:', text);
        }
      }}
    >
      {done ? 'Kopiert ✓' : label}
    </button>
  );
}

export function Alert({ kind = 'error', children }: { kind?: 'error' | 'info' | 'success'; children: ReactNode }) {
  return (
    <div className={`alert ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

export function Card({ title, children, className = '' }: { title?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {title && <h2>{title}</h2>}
      {children}
    </section>
  );
}

export function Spinner() {
  return <span className="spinner" aria-hidden />;
}
