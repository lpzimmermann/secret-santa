import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { GameState } from '../shared/api';
import { api } from '../shared/client';

export const BASE = '';

export const navigate = (path: string) => {
  location.hash = path;
  scrollTo(0, 0);
};

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Polls the public game state. */
export function useGame(gameId: string, intervalMs = 4000) {
  const [game, setGame] = useState<GameState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const g = await api<GameState>(BASE, `/api/games/${encodeURIComponent(gameId)}`);
      if (alive.current) {
        setGame(g);
        setError(null);
      }
      return g;
    } catch (e) {
      if (alive.current) setError(errorText(e));
      return null;
    }
  }, [gameId]);

  useEffect(() => {
    alive.current = true;
    refresh();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, intervalMs);
    return () => {
      alive.current = false;
      clearInterval(t);
    };
  }, [refresh, intervalMs]);

  return { game, error, refresh };
}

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

const STEPS = [
  { phase: 'registration', label: 'Anmeldung' },
  { phase: 'sending', label: 'Lose in den Hut' },
  { phase: 'receiving', label: 'Ziehen' },
  { phase: 'done', label: 'Fertig' },
] as const;

export function Stepper({ phase }: { phase: GameState['phase'] }) {
  // 'done' is a final state: show every step as completed.
  const current = phase === 'done' ? STEPS.length : STEPS.findIndex((s) => s.phase === phase);
  return (
    <ol className="stepper">
      {STEPS.map((s, i) => (
        <li key={s.phase} className={i < current ? 'past' : i === current ? 'now' : ''}>
          <span className="dot">{i < current ? '✓' : i + 1}</span>
          <span className="lbl">{s.label}</span>
        </li>
      ))}
    </ol>
  );
}

export function inviteUrl(gameId: string, token: string) {
  return `${location.origin}${location.pathname}#/g/${encodeURIComponent(gameId)}/join/${encodeURIComponent(token)}`;
}

export function gameUrl(gameId: string) {
  return `${location.origin}${location.pathname}#/g/${encodeURIComponent(gameId)}`;
}
