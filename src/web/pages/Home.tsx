import { useState, type FormEvent } from 'react';
import type { CreateGameResponse } from '../../shared/api';
import { MAX_PARTICIPANTS, MIN_PARTICIPANTS } from '../../shared/protocol';
import { api } from '../../shared/client';
import { store } from '../storage';
import { Alert, BASE, Card, errorText, navigate, Spinner } from '../ui';

export function Home() {
  const [name, setName] = useState('Wichteln ' + new Date().getFullYear());
  const [people, setPeople] = useState('');
  const [budget, setBudget] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const known = store.games();

  const names = people
    .split(/\n|,/)
    .map((s) => s.trim())
    .filter(Boolean);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<CreateGameResponse>(BASE, '/api/games', { body: { name, participants: names, budget, note } });
      store.saveAdminToken(res.id, res.adminToken);
      store.remember({ id: res.id, name, role: 'admin' });
      navigate(`/g/${res.id}/admin/${res.adminToken}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="hero">
        <h1>Wichteln, bei dem wirklich niemand schummeln kann.</h1>
        <p>
          Jede Person wirft anonym ein Los in den Hut und zieht ein fremdes heraus. Zero-Knowledge-Beweise garantieren,
          dass niemand sich selbst zieht oder doppelt mitmacht – ohne dass der Server (oder irgendwer sonst) erfährt, wer
          wen beschenkt. Die Lieferadresse geht verschlüsselt nur an deinen Wichtel.
        </p>
      </section>

      <div className="grid2">
        <Card title="Neue Runde anlegen">
          <form onSubmit={submit} className="form">
            <label>
              Name der Runde
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required />
            </label>
            <label>
              Teilnehmende <small>(eine Person pro Zeile, inkl. dir selbst)</small>
              <textarea
                value={people}
                onChange={(e) => setPeople(e.target.value)}
                rows={6}
                placeholder={'Anna\nBen\nClara'}
                required
              />
              <small className="muted">
                {names.length} Person{names.length === 1 ? '' : 'en'} · {MIN_PARTICIPANTS}–{MAX_PARTICIPANTS} möglich
              </small>
            </label>
            <div className="row2">
              <label>
                Budget <small>(optional)</small>
                <input value={budget} onChange={(e) => setBudget(e.target.value)} maxLength={50} placeholder="z. B. 20 €" />
              </label>
              <label>
                Hinweis <small>(optional)</small>
                <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="Bescherung am 24.12." />
              </label>
            </div>
            {error && <Alert>{error}</Alert>}
            <button className="btn" disabled={busy || names.length < MIN_PARTICIPANTS}>
              {busy && <Spinner />} Runde erstellen
            </button>
          </form>
        </Card>

        <Card title="So funktioniert's">
          <ol className="how">
            <li>
              <b>Anmeldung.</b> Du verschickst persönliche Einladungslinks. Beim Beitreten erzeugt jedes Gerät ein Geheimnis
              und veröffentlicht nur dessen Hash.
            </li>
            <li>
              <b>Lose in den Hut.</b> Jede Person reicht anonym einen öffentlichen Schlüssel ein – mit einem Beweis „ich bin
              dabei und habe noch kein Los abgegeben“, ohne zu verraten, wer sie ist.
            </li>
            <li>
              <b>Ziehen.</b> Jede Person zieht ein Los und beweist dabei, dass es nicht das eigene ist. Die Adresse wird für
              den Besitzer des Loses verschlüsselt.
            </li>
            <li>
              <b>Schenken.</b> Du siehst, wer dein Los gezogen hat, und entschlüsselst die Adresse.
            </li>
          </ol>
        </Card>
      </div>

      {known.length > 0 && (
        <Card title="Deine Runden auf diesem Gerät">
          <ul className="list">
            {known.map((g) => (
              <li key={g.id + g.role}>
                <a
                  href={
                    g.role === 'admin' && store.adminToken(g.id) ? `#/g/${g.id}/admin/${store.adminToken(g.id)}` : `#/g/${g.id}`
                  }
                >
                  {g.name}
                </a>{' '}
                <span className="tag">{g.role === 'admin' ? 'Organisation' : 'Teilnahme'}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
