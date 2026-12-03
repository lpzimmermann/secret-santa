import { useState } from 'react';
import { join, loadZk, newSecret, syncKeyShares, type LocalSecret } from '../../shared/client';
import type { GameState } from '../../shared/api';
import { api } from '../../shared/client';
import { store } from '../storage';
import { Alert, BASE, Card, errorText, navigate, Spinner, useGame } from '../ui';

export function Join({ gameId, invite }: { gameId: string; invite: string }) {
  const { game, error } = useGame(gameId, 10_000);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const existing = store.secret(gameId);

  async function doJoin() {
    setBusy(true);
    setErr(null);
    try {
      const zk = await loadZk();
      const saved: LocalSecret = await join(BASE, zk, gameId, invite, await newSecret(gameId));
      store.saveSecret(saved);
      // Hand our partner key to excluded partners who already joined (the rest happens later).
      try {
        await syncKeyShares(BASE, zk, await api<GameState>(BASE, `/api/games/${gameId}`), saved);
      } catch {
        /* retried automatically on the game page */
      }
      store.remember({ id: gameId, name: game?.name ?? 'Wichteln', role: 'player' });
      // The organiser joined via "Das bin ich": go back to the admin view, which has the start button.
      const adminToken = store.adminToken(gameId);
      navigate(adminToken ? `/g/${gameId}/admin/${adminToken}` : `/g/${gameId}`);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (error && !game) return <Alert>{error}</Alert>;
  if (!game) return <p className="muted">Lade …</p>;

  if (existing) {
    return (
      <Card title={`Du bist bereits dabei als ${existing.name}`}>
        <a className="btn" href={`#/g/${gameId}`}>
          Zum Spiel
        </a>
      </Card>
    );
  }

  return (
    <Card title={`Einladung: ${game.name}`}>
      {game.phase !== 'registration' ? (
        <Alert>Die Anmeldung ist bereits geschlossen.</Alert>
      ) : (
        <>
          <p>
            Beim Beitreten erzeugt dein Browser ein <b>geheimes Schlüsselmaterial</b>, das dieses Gerät nie verlässt. Der
            Server erhält nur einen Hash davon. Benutze für alle weiteren Schritte dasselbe Gerät und denselben Browser –
            oder sichere dir danach den Wiederherstellungscode.
          </p>
          {err && <Alert>{err}</Alert>}
          <button className="btn" onClick={doJoin} disabled={busy}>
            {busy && <Spinner />} Beitreten
          </button>
        </>
      )}
    </Card>
  );
}
