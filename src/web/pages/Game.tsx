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
import { Progress } from './Admin';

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
        if (!stop) setD({ sent: false, drawn: false, assignment: null, partners });
        return;
      }
      const own = await myNullifier(zk, secret, game);
      const assignment = await myAssignment(zk, game, secret);
      if (!stop) {
        setD({
          sent: game.slots.some((s) => s.nullifier === own),
          drawn: game.participants.find((p) => p.idx === secret.idx)?.hasSanta ?? false,
          assignment,
          partners,
        });
      }
    })().catch(() => {});
    return () => {
      stop = true;
    };
  }, [game, secret]);
  return d;
}

export function Game({ gameId }: { gameId: string }) {
  const { game, error, refresh } = useGame(gameId);
  const [secret, setSecretState] = useState<LocalSecret | null>(() => store.secret(gameId));
  const derived = useDerived(game, secret);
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
      await submitSender(BASE, zk, fresh, secret!, setSecret, setStatus);
      setInfo('Dein Los liegt anonym im Hut. 🎩');
    });

  const draw = (details: { address: string; wishes: string }) =>
    run(async () => {
      setStatus('Lade Beweis-System …');
      const zk = await loadZk();
      const fresh = (await refresh()) ?? game!;
      const res = await drawReceiver(BASE, zk, fresh, secret!, details, setStatus);
      if (res.kind === 'restarted') {
        setInfo(
          'Für dich war kein erlaubtes Los mehr übrig (nur dein eigenes oder das deines Partners). Die Runde wurde deshalb neu gestartet – alle werfen ihr Los noch einmal in den Hut. Das passiert beim Wichteln manchmal und verrät nichts über die neue Runde.',
        );
      } else {
        setInfo('Gezogen! Dein Wichtel bekommt deine Adresse verschlüsselt.');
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
          {info && <Alert kind="success">{info}</Alert>}
          {busy && (
            <Alert kind="info">
              <Spinner /> {status || 'Bitte warten …'}
            </Alert>
          )}

          {game.phase === 'registration' && (
            <Card title="Warten auf die anderen">
              <p>Sobald alle beigetreten sind, startet die Organisation das Spiel. Diese Seite aktualisiert sich selbst.</p>
              <Participants game={game} />
            </Card>
          )}

          {game.phase === 'sending' && derived && (
            <Card title="Schritt 2: Dein Los in den Hut werfen">
              {derived.sent ? (
                <p>✅ Dein Los ist im Hut. Warte, bis alle ihr Los abgegeben haben.</p>
              ) : (
                <>
                  <p>
                    Dein Browser erzeugt ein RSA-Schlüsselpaar und reicht den öffentlichen Schlüssel als dein Los ein – mit
                    einem Zero-Knowledge-Beweis, dass du teilnimmst, aber <b>ohne zu verraten, wer du bist</b>. Wer dein Los
                    zieht, kann dir damit später die Adresse verschlüsselt schicken.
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
            <DrawForm busy={busy} onDraw={draw} />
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

function DrawForm({ busy, onDraw }: { busy: boolean; onDraw: (d: { address: string; wishes: string }) => void }) {
  const [address, setAddress] = useState('');
  const [wishes, setWishes] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onDraw({ address: address.trim(), wishes: wishes.trim() });
  };
  return (
    <Card title="Schritt 3: Ein Los ziehen">
      <p>
        Du ziehst zufällig ein fremdes Los. Der Zero-Knowledge-Beweis stellt sicher, dass es nicht dein eigenes ist – ohne
        zu verraten, welches deins ist. Deine Angaben werden mit dem Schlüssel auf dem Los verschlüsselt: <b>nur dein
        Wichtel</b> kann sie lesen.
      </p>
      <form onSubmit={submit} className="form">
        <label>
          Lieferadresse
          <textarea
            rows={3}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder={'Max Mustermann\nMusterstraße 1\n12345 Musterstadt'}
            maxLength={500}
            required
          />
        </label>
        <label>
          Wünsche / Hinweise <small>(optional)</small>
          <textarea
            rows={2}
            value={wishes}
            onChange={(e) => setWishes(e.target.value)}
            placeholder="Ich mag Tee, Bücher und Socken …"
            maxLength={1000}
          />
        </label>
        <button className="btn" disabled={busy || !address.trim()}>
          {busy && <Spinner />} Los ziehen
        </button>
      </form>
    </Card>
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
      {assignment.details ? (
        <>
          <h3>Lieferadresse</h3>
          <pre className="addr">{assignment.details.address}</pre>
          {assignment.details.wishes && (
            <>
              <h3>Wünsche</h3>
              <p className="pre">{assignment.details.wishes}</p>
            </>
          )}
        </>
      ) : (
        <Alert>
          Der Schlüssel zum Entschlüsseln der Adresse fehlt auf diesem Gerät. Stelle den Wiederherstellungscode des Geräts
          wieder her, mit dem du dein Los eingeworfen hast.
        </Alert>
      )}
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
            Dieser Code enthält dein Geheimnis und deinen privaten Schlüssel. Wer ihn hat, kann in deinem Namen handeln und
            deine Zuordnung sehen – gib ihn niemandem. Nach dem Einwerfen deines Loses ändert er sich (neuer Schlüssel),
            sichere ihn dann ggf. erneut.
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
