import { useEffect, useState } from 'react';
import type { GameState, Invite } from '../../shared/api';
import { api } from '../../shared/client';
import { store } from '../storage';
import { Alert, BASE, Card, CopyButton, errorText, gameUrl, inviteUrl, Spinner, Stepper, useGame } from '../ui';

export function Admin({ gameId, token }: { gameId: string; token: string }) {
  const { game, error, refresh } = useGame(gameId);
  const [invites, setInvites] = useState<Invite[] | null>(null);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    store.saveAdminToken(gameId, token);
  }, [gameId, token]);

  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const res = await api<{ invites: Invite[] }>(BASE, `/api/games/${gameId}/admin`, { admin: token });
        if (!stop) setInvites(res.invites);
      } catch (e) {
        if (!stop) setAdminError(errorText(e));
      }
    };
    load();
    const t = setInterval(load, 5000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [gameId, token]);

  useEffect(() => {
    if (game) store.remember({ id: gameId, name: game.name, role: 'admin' });
  }, [game, gameId]);

  async function start() {
    setBusy(true);
    setAdminError(null);
    try {
      await api<GameState>(BASE, `/api/games/${gameId}/start`, { method: 'POST', body: {}, admin: token });
      await refresh();
    } catch (e) {
      setAdminError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (error && !game) return <Alert>{error}</Alert>;
  if (!game) return <p className="muted">Lade …</p>;
  const joined = game.participants.filter((p) => p.identity).length;
  const all = game.participants.length;
  const shareAll = invites?.map((i) => `${i.name}: ${inviteUrl(gameId, i.token)}`).join('\n') ?? '';

  return (
    <>
      <h1>{game.name}</h1>
      <p className="muted">Organisationsansicht · Diesen Link nicht teilen – er ist dein Admin-Zugang.</p>
      <Stepper phase={game.phase} />

      {game.phase === 'registration' && (
        <Card title={`Einladungen verschicken (${joined}/${all} beigetreten)`}>
          <p>
            Schicke jeder Person <b>ihren eigenen</b> Link (z. B. per Messenger). Jeder Link funktioniert genau einmal. Du
            selbst klickst bei deinem Namen auf „Das bin ich“.
          </p>
          {adminError && <Alert>{adminError}</Alert>}
          <ul className="invites">
            {invites?.map((i) => (
              <li key={i.idx} className={i.joined ? 'ok' : ''}>
                <span className="who">
                  {i.joined ? '✅' : '⏳'} {i.name}
                </span>
                {!i.joined && (
                  <span className="actions">
                    <CopyButton text={inviteUrl(gameId, i.token)} label="Link kopieren" />
                    <a className="btn small ghost" href={`#/g/${gameId}/join/${i.token}`} title="Mit diesem Browser beitreten">
                      Das bin ich
                    </a>
                  </span>
                )}
              </li>
            ))}
          </ul>
          <div className="row-actions">
            <CopyButton text={shareAll} label="Alle Links kopieren" />
            <button className="btn" onClick={start} disabled={busy || joined < all}>
              {busy && <Spinner />} Anmeldung schließen &amp; starten
            </button>
          </div>
          {joined < all && <p className="muted small">Starten geht, sobald alle beigetreten sind.</p>}
          <Exclusions game={game} />
        </Card>
      )}

      {game.phase !== 'registration' && (
        <Card title="Das Spiel läuft">
          <p>
            Alle Teilnehmenden finden ihren Fortschritt unter dem Spiel-Link (sie brauchen dafür das Gerät, mit dem sie
            beigetreten sind, oder ihren Wiederherstellungscode).
          </p>
          <div className="row-actions">
            <CopyButton text={gameUrl(gameId)} label="Spiel-Link kopieren" />
            <a className="btn" href={`#/g/${gameId}`}>
              Zu meiner Teilnahme
            </a>
          </div>
          <Progress game={game} />
        </Card>
      )}
    </>
  );
}

/** Start button for the organiser, usable from any page in this browser that holds the admin token. */
export function StartButton({ game, token, onStarted }: { game: GameState; token: string; onStarted: () => unknown }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const joined = game.participants.filter((p) => p.identity).length;
  const all = game.participants.length;
  return (
    <>
      {err && <Alert>{err}</Alert>}
      <button
        className="btn"
        disabled={busy || joined < all}
        onClick={async () => {
          setBusy(true);
          setErr(null);
          try {
            await api<GameState>(BASE, `/api/games/${game.id}/start`, { method: 'POST', body: {}, admin: token });
            await onStarted();
          } catch (e) {
            setErr(errorText(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy && <Spinner />} Anmeldung schließen &amp; starten
      </button>
      {joined < all && <p className="muted small">Starten geht, sobald alle beigetreten sind ({joined}/{all}).</p>}
    </>
  );
}

export function Exclusions({ game }: { game: GameState }) {
  if (!game.exclusions.length) return null;
  const name = (i: number) => game.participants.find((p) => p.idx === i)?.name ?? '?';
  return (
    <p className="muted small">
      Ziehen sich nicht gegenseitig: {game.exclusions.map(([a, b]) => `${name(a)} ↔ ${name(b)}`).join(', ')}
    </p>
  );
}

export function Progress({ game }: { game: GameState }) {
  const n = game.participants.length;
  const claimed = game.slots.filter((s) => s.receiverIdx !== null).length;
  return (
    <div className="progress">
      <div>
        <span className="muted">Lose im Hut</span>
        <meter min={0} max={n} value={game.slots.length} />
        <b>
          {game.slots.length}/{n}
        </b>
      </div>
      <div>
        <span className="muted">Gezogen</span>
        <meter min={0} max={n} value={claimed} />
        <b>
          {claimed}/{n}
        </b>
      </div>
      {game.restarts > 0 && (
        <p className="muted small">
          Runde {game.round + 1}: {game.restarts}× neu gestartet, weil die letzte Person nur noch ihr eigenes Los übrig
          hatte.
        </p>
      )}
    </div>
  );
}
