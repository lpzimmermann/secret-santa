import { useEffect, useState } from 'react';
import { api, type AdminView } from '../../shared/api';
import { Alert, Card, CopyButton, errorText, personUrl } from '../ui';

export function Admin({ gameId, token }: { gameId: string; token: string }) {
  const [view, setView] = useState<AdminView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    const load = () =>
      api<AdminView>(`/api/games/${gameId}/admin`, { headers: { 'x-admin-token': token } })
        .then((v) => !stop && (setView(v), setError(null)))
        .catch((e) => !stop && setError(errorText(e)));
    load();
    const t = setInterval(() => document.visibilityState === 'visible' && load(), 5000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [gameId, token]);

  if (error && !view) return <Alert>{error}</Alert>;
  if (!view) return <p className="muted">Lade …</p>;

  const seen = view.people.filter((p) => p.seen).length;
  const all = view.people.map((p) => `${p.name}: ${personUrl(gameId, p.token)}`).join('\n');

  return (
    <>
      <h1>{view.name}</h1>
      <p className="muted">
        Organisationsansicht · Diesen Link nicht teilen.
        {view.budget && ` · Budget: ${view.budget}`}
        {view.note && ` · ${view.note}`}
      </p>

      <Card title={`Links verschicken (${seen}/${view.people.length} haben nachgeschaut)`}>
        <p>
          Die Auslosung steht. Schicke jeder Person <b>ihren eigenen</b> Link. Wer ihn öffnet, sieht, wen er oder sie
          beschenkt. Deinen eigenen Link öffnest du einfach selbst.
        </p>
        <ul className="invites">
          {view.people.map((p) => (
            <li key={p.idx} className={p.seen ? 'ok' : ''}>
              <span className="who">
                {p.seen ? '✅' : '✉️'} {p.name}
              </span>
              <span className="actions">
                <CopyButton text={personUrl(gameId, p.token)} label="Link kopieren" />
                <a className="btn small ghost" href={`#/g/${gameId}/p/${p.token}`}>
                  Öffnen
                </a>
              </span>
            </li>
          ))}
        </ul>
        <div className="row-actions">
          <CopyButton text={all} label="Alle Links kopieren" />
        </div>
        {view.exclusions.length > 0 && (
          <p className="muted small">Ziehen sich nicht gegenseitig: {view.exclusions.map(([a, b]) => `${a} ↔ ${b}`).join(', ')}</p>
        )}
      </Card>
    </>
  );
}
