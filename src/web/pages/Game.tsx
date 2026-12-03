import { useEffect, useState, type FormEvent } from 'react';
import type { GameState } from '../../shared/api';
import {
  decodeBackup,
  drawReceiver,
  encodeBackup,
  excludedPartners,
  syncKeyShares,
  type Excluded,
  loadZk,
  myAssignment,
  myNullifier,
  submitSender,
  type Assignment,
  type LocalSecret,
} from '../../shared/client';
import { excludedFor } from '../../shared/protocol';
import { store } from '../storage';
import { Alert, BASE, Card, CopyButton, errorText, Spinner, Stepper, useGame } from '../ui';
import { Progress, StartButton } from './Admin';

interface Derived {
  /** I already put my note into the hat this round. */
  sent: boolean;
  /** Someone drew me (I have a Santa). */
  drawn: boolean;
  assignment: Assignment | null;
  /** Excluded partners and whether we already hold their partner key. */
  partners: Excluded[];
}

function useDerived(game: GameState | null, secret: LocalSecret | null) {
  const [d, setD] = useState<Derived | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!game || !secret) {
      setD(null);
      return;
    }
    let stop = false;
    (async () => {
      const zk = await loadZk();
      const partners = await excludedPartners(zk, game, secret);
      if (game.phase === 'registration') {
        if (!stop) {
          setError(null);
          setD({ sent: false, drawn: false, assignment: null, partners });
        }
        return;
      }
      const own = await myNullifier(zk, secret, game);
      const assignment = await myAssignment(zk, game, secret);
      if (!stop) {
        setError(null);
        setD({
          sent: game.slots.some((s) => s.nullifier === own),
          drawn: game.participants.find((p) => p.idx === secret.idx)?.hasSanta ?? false,
          assignment,
          partners,
        });
      }
    })().catch((e) => {
      if (!stop) setError(errorText(e));
    });
    return () => {
      stop = true;
    };
  }, [game, secret]);
  return { derived: d, derivedError: error };
}

export function Game({ gameId }: { gameId: string }) {
  const { game, error, refresh } = useGame(gameId);
  const [secret, setSecretState] = useState<LocalSecret | null>(() => store.secret(gameId));
  const { derived, derivedError } = useDerived(game, secret);
  const adminToken = store.adminToken(gameId);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const setSecret = (s: LocalSecret) => {
    store.saveSecret(s);
    setSecretState(s);
  };

  useEffect(() => {
    if (game && secret) store.remember({ id: gameId, name: game.name, role: 'player' });
  }, [game, secret, gameId]);

  // Partner-key exchange runs in the background whenever a partner still lacks our key.
  useEffect(() => {
    if (!game || !secret || game.phase === 'done') return;
    const pending = excludedFor(game.exclusions, secret.idx).some(
      (j) =>
        !game.keyShares.some((s) => s.from === secret.idx && s.to === j) &&
        game.participants.find((p) => p.idx === j)?.exchangeKey,
    );
    if (!pending) return;
    loadZk()
      .then((zk) => syncKeyShares(BASE, zk, game, secret))
      .then(() => refresh())
      .catch(() => {});
  }, [game, secret, refresh]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setErr(null);
    setInfo(null);
    try {
      await fn();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
      setStatus('');
      await refresh();
    }
  }

  const send = () =>
    run(async () => {
      setStatus('Lade Beweis-System …');
      const zk = await loadZk();
      const fresh = (await refresh()) ?? game!;
      await submitSender(BASE, zk, fresh, secret!, setStatus);
      setInfo('Dein Los liegt anonym im Hut. 🎩');
    });

  const draw = () =>
    run(async () => {
      setStatus('Lade Beweis-System …');
      const zk = await loadZk();
      const fresh = (await refresh()) ?? game!;
      const res = await drawReceiver(BASE, zk, fresh, secret!, setStatus);
      if (res.kind === 'restarted') {
        setInfo(
          'Für dich war kein erlaubtes Los mehr übrig (nur dein eigenes oder das deines Partners). Die Runde wurde deshalb neu gestartet – alle werfen ihr Los noch einmal in den Hut. Das passiert beim Wichteln manchmal und verrät nichts über die neue Runde.',
        );
      } else {
        setInfo('Gezogen! 🎉');
      }
    });

  if (error && !game) return <Alert>{error}</Alert>;
  if (!game) return <p className="muted">Lade …</p>;

  return (
    <>
      <h1>{game.name}</h1>
      {(game.budget || game.note) && (
        <p className="muted">
          {game.budget && <>Budget: {game.budget}</>}
          {game.budget && game.note && ' · '}
          {game.note}
        </p>
      )}
      <Stepper phase={game.phase} />

      {!secret ? (
        <Restore gameId={gameId} game={game} onRestore={setSecret} />
      ) : (
        <>
          <p className="muted">
            Angemeldet als <b>{secret.name}</b>
          </p>
          {derived && derived.partners.length > 0 && <PartnerStatus partners={derived.partners} />}
          {err && <Alert>{err}</Alert>}
          {derivedError && !derived && (
            <Alert>
              Dein Stand konnte nicht berechnet werden: {derivedError}. Lade die Seite neu; wenn es bleibt, öffne sie in einem
              aktuellen Chrome, Firefox oder Safari.
            </Alert>
          )}
          {!derived && !derivedError && game.phase !== 'registration' && (
            <p className="muted">
              <Spinner /> Lade Beweis-System …
            </p>
          )}
          {info && <Alert kind="success">{info}</Alert>}
          {busy && (
            <Alert kind="info">
              <Spinner /> {status || 'Bitte warten …'}
            </Alert>
          )}

          {game.phase === 'registration' && (
            <Card title="Warten auf die anderen">
              {game.participants.every((p) => p.identity) ? (
                <p>
                  <b>Alle sind beigetreten.</b>{' '}
                  {adminToken
                    ? 'Du organisierst diese Runde – starte jetzt das Spiel, damit alle ihr Los einwerfen können.'
                    : 'Jetzt muss die Organisation das Spiel starten. Diese Seite aktualisiert sich selbst.'}
                </p>
              ) : (
                <p>Sobald alle beigetreten sind, startet die Organisation das Spiel. Diese Seite aktualisiert sich selbst.</p>
              )}
              <Participants game={game} />
              {adminToken && (
                <div className="row-actions">
                  <StartButton game={game} token={adminToken} onStarted={refresh} />
                  <a className="btn ghost" href={`#/g/${gameId}/admin/${adminToken}`}>
                    Zur Organisationsansicht
                  </a>
                </div>
              )}
            </Card>
          )}

          {game.phase === 'sending' && derived && (
            <Card title="Schritt 2: Dein Los in den Hut werfen">
              {derived.sent ? (
                <p>
                  ✅ Dein Los ist im Hut. Gezogen wird erst, wenn <b>alle</b> Lose drin sind – so hat jede Person beim Ziehen
                  die volle Auswahl. Diese Seite aktualisiert sich selbst.
                </p>
              ) : (
                <>
                  <p>
                    Dein Los ist eine Zufallszahl. Dein Browser reicht sie mit einem Zero-Knowledge-Beweis ein, dass du
                    teilnimmst und noch kein Los abgegeben hast – <b>ohne zu verraten, wer du bist</b>. Gezogen wird erst,
                    wenn alle Lose im Hut sind.
                  </p>
                  <details className="hint">
                    <summary>Maximale Anonymität</summary>
                    Der Server sieht deine IP-Adresse. Wer ganz sichergehen will, dass selbst der Betreiber Lose nicht
                    zuordnen kann, sendet diesen Schritt über Tor, ein VPN oder ein anderes Netzwerk (z. B. Mobilfunk statt
                    WLAN). Der Server protokolliert keine Anfragen.
                  </details>
                  <button className="btn" onClick={send} disabled={busy}>
                    {busy && <Spinner />} Los anonym einwerfen
                  </button>
                </>
              )}
              <Progress game={game} />
            </Card>
          )}

          {game.phase === 'receiving' && derived && !derived.drawn && (
            <Card title="Schritt 3: Ein Los ziehen">
              <p>
                Alle Lose sind im Hut. Du ziehst zufällig ein Los – nie dein eigenes
                {derived.partners.length > 0 && ' und nie das deines Partners'}. Der Zero-Knowledge-Beweis garantiert das,
                ohne zu verraten, welches Los wem gehört.
              </p>
              <button className="btn" onClick={draw} disabled={busy}>
                {busy && <Spinner />} Los ziehen
              </button>
            </Card>
          )}

          {(game.phase === 'receiving' || game.phase === 'done') && derived && (
            <>
              {derived.drawn && game.phase === 'receiving' && (
                <Card>
                  <p>✅ Du hast gezogen. Warte, bis alle gezogen haben – oder bis jemand dein Los zieht.</p>
                </Card>
              )}
              <AssignmentCard game={game} assignment={derived.assignment} />
              {game.phase === 'receiving' && (
                <Card>
                  <Progress game={game} />
                </Card>
              )}
            </>
          )}

          <Backup secret={secret} />
        </>
      )}
    </>
  );
}

function PartnerStatus({ partners }: { partners: Excluded[] }) {
  return (
    <p className="muted small">
      Du ziehst nicht:{' '}
      {partners.map((p, i) => (
        <span key={p.idx}>
          {i > 0 && ', '}
          <b>{p.name}</b> {p.key ? '🔑✓' : '(Schlüsselaustausch ausstehend – öffnet die Seite, sobald beide beigetreten sind)'}
        </span>
      ))}
    </p>
  );
}

function Participants({ game }: { game: GameState }) {
  return (
    <ul className="people">
      {game.participants.map((p) => (
        <li key={p.idx} className={p.identity ? 'ok' : ''}>
          {p.identity ? '✅' : '⏳'} {p.name}
        </li>
      ))}
    </ul>
  );
}

function AssignmentCard({ game, assignment }: { game: GameState; assignment: Assignment | null }) {
  if (!assignment) {
    return (
      <Card title="Dein Wichtelkind">
        <p className="muted">
          {game.phase === 'done' ? 'Kein Eintrag gefunden.' : 'Noch hat niemand dein Los gezogen. Diese Seite aktualisiert sich selbst.'}
        </p>
      </Card>
    );
  }
  return (
    <Card title="🎁 Dein Wichtelkind" className="highlight">
      <p className="big">{assignment.receiverName}</p>
      <p className="muted">Du beschenkst diese Person. Pssst – nicht verraten!{game.note && ` ${game.note}`}</p>
    </Card>
  );
}

function Backup({ secret }: { secret: LocalSecret }) {
  const [show, setShow] = useState(false);
  const code = encodeBackup(secret);
  return (
    <details className="card backup" onToggle={(e) => setShow((e.target as HTMLDetailsElement).open)}>
      <summary>🔑 Wiederherstellungscode (für anderes Gerät / Backup)</summary>
      {show && (
        <>
          <p className="small">
            Dieser Code enthält dein Geheimnis. Wer ihn hat, kann in deinem Namen handeln und deine Zuordnung sehen – gib
            ihn niemandem.
          </p>
          <textarea readOnly rows={4} value={code} className="mono" onFocus={(e) => e.target.select()} />
          <CopyButton text={code} />
        </>
      )}
    </details>
  );
}

function Restore({ gameId, game, onRestore }: { gameId: string; game: GameState; onRestore: (s: LocalSecret) => void }) {
  const [code, setCode] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <Card title="Auf diesem Gerät bist du nicht angemeldet">
      <p>
        Öffne deinen persönlichen Einladungslink, um beizutreten. Wenn du schon beigetreten bist, öffne die Seite auf
        demselben Gerät – oder füge hier deinen Wiederherstellungscode ein.
      </p>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          try {
            const s = decodeBackup(code);
            if (s.gameId !== gameId) throw new Error('Dieser Code gehört zu einem anderen Spiel');
            onRestore(s);
          } catch (e2) {
            setErr(errorText(e2));
          }
        }}
      >
        <textarea rows={3} className="mono" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Wiederherstellungscode" />
        {err && <Alert>{err}</Alert>}
        <button className="btn" disabled={!code.trim()}>
          Wiederherstellen
        </button>
      </form>
      <Participants game={game} />
    </Card>
  );
}
