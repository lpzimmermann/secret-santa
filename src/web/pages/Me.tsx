import { useEffect, useState } from 'react';
import { api, type MeView } from '../../shared/api';
import { Alert, Card, errorText, Spinner } from '../ui';

export function Me({ gameId, token }: { gameId: string; token: string }) {
  const [view, setView] = useState<MeView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const headers = { 'x-token': token };

  useEffect(() => {
    api<MeView>(`/api/games/${gameId}/me`, { headers }).then(setView, (e) => setError(errorText(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId, token]);

  async function reveal() {
    setBusy(true);
    setError(null);
    try {
      setView(await api<MeView>(`/api/games/${gameId}/reveal`, { method: 'POST', body: {}, headers }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (error && !view) return <Alert>{error}</Alert>;
  if (!view) return <p className="muted">Lade …</p>;

  return (
    <>
      <h1>{view.name}</h1>
      <p className="muted">
        Hallo {view.you}!{view.budget && ` · Budget: ${view.budget}`}
        {view.note && ` · ${view.note}`}
      </p>
      {error && <Alert>{error}</Alert>}
      {view.receiver ? (
        <Card title="🎁 Du beschenkst" className="highlight">
          <p className="big">{view.receiver}</p>
          <p className="muted">Pssst – nicht verraten! Du kannst diesen Link jederzeit wieder öffnen.</p>
        </Card>
      ) : (
        <Card title="Dein Wichtelkind ist ausgelost">
          <p>Schau, dass niemand mitliest, und deck dann auf.</p>
          <button className="btn" onClick={reveal} disabled={busy}>
            {busy && <Spinner />} Aufdecken
          </button>
        </Card>
      )}
    </>
  );
}
