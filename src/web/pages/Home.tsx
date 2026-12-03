import { useMemo, useState, type FormEvent } from 'react';
import { api, type CreateGameResponse } from '../../shared/api';
import { MAX_PARTICIPANTS, MIN_PARTICIPANTS, assignmentExists, parseGroups, type ExclusionPair } from '../../shared/draw';
import { Alert, Card, errorText, known, navigate, Spinner } from '../ui';

export function Home() {
  const [name, setName] = useState('Wichteln ' + new Date().getFullYear());
  const [people, setPeople] = useState('');
  const [budget, setBudget] = useState('');
  const [note, setNote] = useState('');
  const [exclusionText, setExclusionText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const games = known.list();

  const names = people
    .split(/\n|,/)
    .map((s) => s.trim())
    .filter(Boolean);
  const lower = names.map((n) => n.toLowerCase());
  const duplicates = [...new Set(lower.filter((n, i) => lower.indexOf(n) !== i))];
  const groups = parseGroups(exclusionText);
  const unknown = groups.flat().filter((n) => !lower.includes(n.toLowerCase()));
  const tooSmall = groups.some((g) => g.length < 2);
  const feasible = useMemo(() => {
    if (names.length < MIN_PARTICIPANTS || unknown.length || tooSmall || duplicates.length) return null;
    const pairs: ExclusionPair[] = [];
    for (const g of groups) {
      const idx = g.map((n) => lower.indexOf(n.toLowerCase()));
      for (const a of idx) for (const b of idx) if (a < b) pairs.push([a, b]);
    }
    return assignmentExists(names.length, pairs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [people, exclusionText]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<CreateGameResponse>('/api/games', {
        body: { name, participants: names, budget, note, exclusions: groups },
      });
      known.add({ id: res.id, name, adminToken: res.adminToken });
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
        <h1>Wichteln in einer Minute.</h1>
        <p>
          Namen eintragen, Paare ausschließen, fertig. Jede Person bekommt einen eigenen Link und sieht darüber, wen sie
          beschenkt. Niemand zieht sich selbst oder den eigenen Partner.
        </p>
      </section>

      <div className="grid2">
        <Card title="Neue Runde">
          <form onSubmit={submit} className="form">
            <label>
              Name der Runde
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required />
            </label>
            <label>
              Teilnehmende <small>(eine Person pro Zeile, inkl. dir selbst)</small>
              <textarea value={people} onChange={(e) => setPeople(e.target.value)} rows={6} placeholder={'Anna\nBen\nClara'} required />
              <small className="muted">
                {names.length} Person{names.length === 1 ? '' : 'en'} · mindestens {MIN_PARTICIPANTS}, höchstens {MAX_PARTICIPANTS}
              </small>
              {duplicates.length > 0 && <small className="warn">Doppelt: {duplicates.join(', ')}</small>}
            </label>
            <label>
              Wer soll sich nicht gegenseitig ziehen? <small>(optional, z. B. Paare – eine Gruppe pro Zeile)</small>
              <textarea value={exclusionText} onChange={(e) => setExclusionText(e.target.value)} rows={2} placeholder={'Anna & Ben\nClara & David'} />
              {unknown.length > 0 && <small className="warn">Nicht in der Liste: {unknown.join(', ')}</small>}
              {tooSmall && <small className="warn">Jede Zeile braucht mindestens zwei Namen.</small>}
              {feasible === false && <small className="warn">Mit diesen Ausschlüssen geht die Auslosung nicht auf.</small>}
            </label>
            <div className="row2">
              <label>
                Budget <small>(optional)</small>
                <input value={budget} onChange={(e) => setBudget(e.target.value)} maxLength={50} placeholder="z. B. 20 €" />
              </label>
              <label>
                Hinweis <small>(optional)</small>
                <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="Bescherung am 15. Dezember" />
              </label>
            </div>
            {error && <Alert>{error}</Alert>}
            <button
              className="btn"
              disabled={busy || names.length < MIN_PARTICIPANTS || duplicates.length > 0 || unknown.length > 0 || tooSmall || feasible === false}
            >
              {busy && <Spinner />} Auslosen &amp; Links erzeugen
            </button>
          </form>
        </Card>

        <Card title="So funktioniert's">
          <ol className="how">
            <li>
              <b>Auslosen.</b> Beim Erstellen lost der Server sofort aus – zufällig, niemand zieht sich selbst oder den
              Partner.
            </li>
            <li>
              <b>Links verschicken.</b> Jede Person bekommt ihren eigenen Link, z. B. per Messenger.
            </li>
            <li>
              <b>Nachschauen.</b> Link öffnen, auf „Aufdecken“ tippen – fertig.
            </li>
          </ol>
          <p className="muted small">
            Einfache Variante: Der Server kennt die Zuordnung. Als Organisation siehst du sie aber nicht, damit es auch für
            dich eine Überraschung bleibt.
          </p>
        </Card>
      </div>

      {games.length > 0 && (
        <Card title="Deine Runden auf diesem Gerät">
          <ul className="list">
            {games.map((g) => (
              <li key={g.id}>
                <a href={`#/g/${g.id}/admin/${g.adminToken}`}>{g.name}</a>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
