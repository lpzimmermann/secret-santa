// Participant-side protocol logic. Runs in the browser (and in Node for tests).
// Everything secret (sk, RSA private keys) stays on the participant's device.
import type { ApiError, GameState, JoinResponse, PublicSlot } from './api.js';
import { circuits, PROOF_OPTIONS, type CircuitName } from './circuits.js';
import {
  DEADLOCK_PAYLOAD_HASH,
  base64ToBytes,
  buildTree,
  bytesToBase64,
  bytesToField,
  eventIdOf,
  excludedFor,
  fieldToBytes,
  fromHex,
  identityOf,
  identityOfKey,
  merklePath,
  nullifierOf,
  nullifierOfKey,
  padExcluded,
  partnerKeyOf,
  randomField,
  sha256ToField,
  toHex,
  treeRoot,
  type Hasher,
} from './protocol.js';

// ---------------------------------------------------------------------------
// ZK backend (lazy loaded: the WASM prover is several MB)
// ---------------------------------------------------------------------------

export interface Zk {
  hash: Hasher;
  prove(circuit: CircuitName, inputs: Record<string, string | string[]>): Promise<string>;
}

/** Structured reference string: uncompressed G1 points (64 bytes each) and the G2 point. */
export interface CrsData {
  g1: Uint8Array;
  g2: Uint8Array;
}

/** Default CRS source in the browser: served by our own server (see crs/). */
export async function fetchCrs(base = ''): Promise<CrsData> {
  const get = async (f: string) => {
    const res = await fetch(`${base}/crs/${f}`);
    if (!res.ok) throw new Error(`CRS konnte nicht geladen werden (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  };
  const [g1, g2] = await Promise.all([get('bn254_g1.dat'), get('bn254_g2.dat')]);
  // Guard against e.g. an SPA fallback serving index.html: the WASM prover would crash ("unreachable").
  if (g2.length !== 128 || g1.length < 64 * 1024 || g1.length % 64 !== 0) {
    throw new Error('Beweis-Parameter (/crs) ungültig – liefert der Server die Dateien aus crs/ korrekt aus?');
  }
  return { g1, g2 };
}

let zkPromise: Promise<Zk> | null = null;

/**
 * Loads Barretenberg (WASM) lazily. Hashing works immediately; the CRS needed for proving
 * is loaded on the first proof only.
 */
export function loadZk(loadCrs: () => Promise<CrsData> = () => fetchCrs()): Promise<Zk> {
  zkPromise ??= (async () => {
    const [{ Barretenberg, BackendType, UltraHonkBackend }, { Noir }] = await Promise.all([
      import('@aztec/bb.js'),
      import('@noir-lang/noir_js'),
    ]);
    const isolated = typeof globalThis.crossOriginIsolated === 'boolean' && globalThis.crossOriginIsolated;
    const threads = isolated ? Math.min(globalThis.navigator?.hardwareConcurrency ?? 1, 8) : 1;
    const inBrowser = typeof window !== 'undefined';
    const api = await Barretenberg.new({
      threads,
      skipSrsInit: true,
      backend: inBrowser ? BackendType.WasmWorker : BackendType.Wasm,
    });
    let srs: Promise<void> | null = null;
    const ensureSrs = () =>
      (srs ??= loadCrs().then(async ({ g1, g2 }) => {
        await api.srsInitSrs({ pointsBuf: g1, numPoints: g1.length / 64, g2Point: g2 });
      }));
    const hash: Hasher = async (inputs) => bytesToField((await api.poseidon2Hash({ inputs: inputs.map(fieldToBytes) })).hash);
    const prove = async (circuit: CircuitName, inputs: Record<string, string | string[]>) => {
      await ensureSrs();
      const artifact = circuits[circuit];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const noir = new Noir(artifact as any);
      const { witness } = await noir.execute(inputs);
      const backend = new UltraHonkBackend(artifact.bytecode, api);
      const { proof } = await backend.generateProof(witness, PROOF_OPTIONS);
      return bytesToBase64(proof);
    };
    return { hash, prove };
  })();
  zkPromise.catch(() => (zkPromise = null));
  return zkPromise;
}

// ---------------------------------------------------------------------------
// Local secrets
// ---------------------------------------------------------------------------

export interface RoundKeys {
  /** RSA-OAEP private key (JWK). */
  privateKey: JsonWebKey;
  /** RSA-OAEP public key (SPKI, base64); its hash is the sender randomness r. */
  publicKey: string;
}

export interface LocalSecret {
  v: 2;
  gameId: string;
  idx: number;
  name: string;
  /** The participant's secret field element (hex). Never leaves the device. */
  sk: string;
  /** Authenticates uploads of partner-key shares. */
  participantToken: string;
  /** RSA key pair on which excluded partners send us their partner key. */
  exchange: RoundKeys;
  rounds: Record<string, RoundKeys>;
}

export async function newSecret(gameId: string): Promise<LocalSecret> {
  return {
    v: 2,
    gameId,
    idx: -1,
    name: '',
    sk: toHex(randomField()),
    participantToken: '',
    exchange: await generateRsaKeys(),
    rounds: {},
  };
}

export function encodeBackup(s: LocalSecret): string {
  return bytesToBase64(new TextEncoder().encode(JSON.stringify(s)));
}

export function decodeBackup(code: string): LocalSecret {
  const s = JSON.parse(new TextDecoder().decode(base64ToBytes(code.trim()))) as LocalSecret;
  if (s?.v !== 2 || typeof s.gameId !== 'string' || typeof s.sk !== 'string' || typeof s.idx !== 'number' || !s.exchange) {
    throw new Error('Ungültiger Wiederherstellungscode');
  }
  fromHex(s.sk);
  s.rounds ??= {};
  return s;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

export class ApiRequestError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: ApiError['code'],
  ) {
    super(message);
  }
}

export async function api<T>(base: string, path: string, init?: { method?: string; body?: unknown; admin?: string }): Promise<T> {
  const headers: Record<string, string> = {};
  if (init?.body !== undefined) headers['content-type'] = 'application/json';
  if (init?.admin) headers['x-admin-token'] = init.admin;
  const res = await fetch(base + path, {
    method: init?.method ?? (init?.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    credentials: 'omit',
    cache: 'no-store',
  });
  const data = (await res.json().catch(() => ({}))) as T & ApiError;
  if (!res.ok) throw new ApiRequestError(res.status, data.error ?? `HTTP ${res.status}`, data.code);
  return data;
}

// ---------------------------------------------------------------------------
// Protocol steps
// ---------------------------------------------------------------------------

export async function myIdentity(zk: Zk, secret: LocalSecret): Promise<string> {
  return toHex(await identityOf(zk.hash, fromHex(secret.sk)));
}

export async function myNullifier(zk: Zk, secret: LocalSecret, game: GameState): Promise<string> {
  const eventId = await eventIdOf(zk.hash, fromHex(game.salt), game.round);
  if (toHex(eventId) !== game.eventId) throw new Error('Event-ID des Servers stimmt nicht – Abbruch');
  return toHex(await nullifierOf(zk.hash, fromHex(secret.sk), eventId));
}

/** Registration: publish the identity commitment using the personal invite. Returns the completed secret. */
export async function join(base: string, zk: Zk, gameId: string, inviteToken: string, secret: LocalSecret): Promise<LocalSecret> {
  const identity = await myIdentity(zk, secret);
  const res = await api<JoinResponse>(base, `/api/games/${gameId}/join`, {
    body: { inviteToken, identity, exchangeKey: secret.exchange.publicKey },
  });
  return { ...secret, idx: res.idx, name: res.name, participantToken: res.participantToken };
}

// ---------------------------------------------------------------------------
// Partner-key exchange (exclusions)
// ---------------------------------------------------------------------------

/**
 * Leaves our partner key k for every excluded partner who has joined and does not have it yet.
 * Encrypted to the partner's exchange key, so only they can read it. Safe to call repeatedly.
 * Returns the names of partners we could not serve yet (not joined).
 */
export async function syncKeyShares(base: string, zk: Zk, game: GameState, secret: LocalSecret): Promise<string[]> {
  if (game.phase === 'done') return [];
  const waiting: string[] = [];
  let k: string | null = null;
  for (const j of excludedFor(game.exclusions, secret.idx)) {
    const partner = game.participants.find((p) => p.idx === j)!;
    if (game.keyShares.some((s) => s.from === secret.idx && s.to === j)) continue;
    if (!partner.exchangeKey) {
      waiting.push(partner.name);
      continue;
    }
    k ??= toHex(await partnerKeyOf(zk.hash, fromHex(secret.sk)));
    const pub = await crypto.subtle.importKey('spki', base64ToBytes(partner.exchangeKey) as BufferSource, RSA, false, ['encrypt']);
    const ciphertext = bytesToBase64(new Uint8Array(await crypto.subtle.encrypt(RSA, pub, new TextEncoder().encode(k))));
    await api(base, `/api/games/${game.id}/shares`, {
      body: { from: secret.idx, participantToken: secret.participantToken, to: j, ciphertext },
    });
  }
  return waiting;
}

export interface Excluded {
  idx: number;
  name: string;
  identity: string;
  /** Their partner key (hex), or null if not received yet. */
  key: string | null;
}

/** Excluded partners with their decrypted and verified partner keys, in circuit order. */
export async function excludedPartners(zk: Zk, game: GameState, secret: LocalSecret): Promise<Excluded[]> {
  const priv = await crypto.subtle.importKey('jwk', secret.exchange.privateKey, RSA, false, ['decrypt']);
  const out: Excluded[] = [];
  for (const j of excludedFor(game.exclusions, secret.idx)) {
    const partner = game.participants.find((p) => p.idx === j)!;
    const share = game.keyShares.find((s) => s.from === j && s.to === secret.idx);
    let key: string | null = null;
    if (share && partner.identity) {
      try {
        const plain = new TextDecoder().decode(await crypto.subtle.decrypt(RSA, priv, base64ToBytes(share.ciphertext) as BufferSource));
        // Only accept a key that really belongs to the partner's registered identity.
        if (toHex(await identityOfKey(zk.hash, fromHex(plain))) === partner.identity) key = toHex(fromHex(plain));
      } catch {
        /* invalid share: treat as missing */
      }
    }
    out.push({ idx: j, name: partner.name, identity: partner.identity ?? '', key });
  }
  return out;
}

/**
 * Algorithm 3 – put your (anonymous) note into the hat.
 * `persist` is called with the fresh RSA keys before anything is sent, so they are never lost.
 */
export async function submitSender(
  base: string,
  zk: Zk,
  game: GameState,
  secret: LocalSecret,
  persist: (s: LocalSecret) => void,
  onStatus: (msg: string) => void = () => {},
) {
  if (game.phase !== 'sending') throw new Error('Gerade werden keine Lose angenommen');
  const sk = fromHex(secret.sk);
  const identity = await myIdentity(zk, secret);

  // Rebuild the participants tree locally and compare with the server's root.
  onStatus('Prüfe Teilnehmerliste …');
  const leaves = game.participants.map((p) => (p.identity ? fromHex(p.identity) : 0n));
  const levels = await buildTree(zk.hash, leaves);
  if (toHex(treeRoot(levels)) !== game.root) throw new Error('Merkle-Root des Servers stimmt nicht – Abbruch');
  const leafIndex = game.participants.findIndex((p) => p.identity === identity);
  if (leafIndex < 0) throw new Error('Du bist in diesem Spiel nicht registriert');

  const nullifier = await myNullifier(zk, secret, game);
  if (game.slots.some((s) => s.nullifier === nullifier)) return { alreadyDone: true };

  let keys = secret.rounds[String(game.round)];
  if (!keys) {
    onStatus('Erzeuge RSA-Schlüssel …');
    keys = await generateRsaKeys();
    secret = { ...secret, rounds: { ...secret.rounds, [String(game.round)]: keys } };
    persist(secret);
  }
  const r = await sha256ToField(base64ToBytes(keys.publicKey));

  onStatus('Erzeuge Zero-Knowledge-Beweis …');
  const proof = await zk.prove('sender', {
    sk: toHex(sk),
    leaf_index: toHex(BigInt(leafIndex)),
    siblings: merklePath(levels, leafIndex).map(toHex),
    root: game.root!,
    event_id: game.eventId,
    r: toHex(r),
    nullifier,
  });

  onStatus('Sende anonym …');
  await api(base, `/api/games/${game.id}/senders`, {
    body: { round: game.round, r: toHex(r), publicKey: keys.publicKey, nullifier, proof },
  });
  return { alreadyDone: false };
}

export interface DeliveryDetails {
  address: string;
  wishes: string;
}

export type DrawResult = { kind: 'drawn' } | { kind: 'restarted' } | { kind: 'already' };

/**
 * Algorithm 4 – draw a note from the hat (never your own) and leave your encrypted
 * delivery details for that sender. Retries on collisions; restarts the round on deadlock.
 */
export async function drawReceiver(
  base: string,
  zk: Zk,
  initial: GameState,
  secret: LocalSecret,
  details: DeliveryDetails,
  onStatus: (msg: string) => void = () => {},
  pick: <T>(xs: T[]) => T = randomPick,
): Promise<DrawResult> {
  let game = initial;
  const identity = await myIdentity(zk, secret);
  const me = game.participants.find((p) => p.identity === identity);
  if (!me) throw new Error('Du bist in diesem Spiel nicht registriert');

  const excluded = await excludedPartners(zk, game, secret);
  const missing = excluded.filter((e) => !e.key).map((e) => e.name);
  if (missing.length) {
    throw new Error(
      `Es fehlt noch der Partner-Schlüssel von ${missing.join(', ')}. ` +
        'Diese Person muss die Spielseite einmal öffnen, dann geht es weiter.',
    );
  }
  const excludedKeys = padExcluded(excluded.map((e) => e.key!), toHex(0n));
  const excludedIds = padExcluded(excluded.map((e) => e.identity), toHex(0n));

  for (let attempt = 0; attempt < 20; attempt++) {
    if (game.phase !== 'receiving') throw new Error('Gerade wird nicht gezogen');
    if (game.participants.find((p) => p.idx === me.idx)?.hasSanta) return { kind: 'already' };
    const own = await myNullifier(zk, secret, game);
    const eventId = fromHex(game.eventId);
    const forbidden = new Set([own]);
    for (const e of excluded) forbidden.add(toHex(await nullifierOfKey(zk.hash, fromHex(e.key!), eventId)));
    const open = game.slots.filter((s) => s.receiverIdx === null);
    const candidates = open.filter((s) => !forbidden.has(s.nullifier));
    const proveFor = async (slot: PublicSlot, payloadHash: bigint, mode: 0 | 1) =>
      zk.prove('receiver', {
        sk: secret.sk,
        excluded_keys: excludedKeys,
        receiver_id: identity,
        event_id: game.eventId,
        sender_nullifier: slot.nullifier,
        payload_hash: toHex(payloadHash),
        mode: toHex(BigInt(mode)),
        excluded_ids: excludedIds,
      });

    if (candidates.length === 0) {
      // Every remaining slot is ours or an excluded partner's: prove that and restart the round.
      onStatus('Für dich ist kein erlaubtes Los mehr übrig – Runde wird neu gestartet …');
      const proofs = [];
      for (const slot of open) proofs.push({ nullifier: slot.nullifier, proof: await proveFor(slot, DEADLOCK_PAYLOAD_HASH, 1) });
      await api(base, `/api/games/${game.id}/deadlock`, { body: { round: game.round, receiverIdx: me.idx, proofs } });
      return { kind: 'restarted' };
    }

    const slot = pick(candidates);
    onStatus('Verschlüssele deine Lieferadresse …');
    const payload = await encryptFor(slot, details);
    onStatus('Erzeuge Zero-Knowledge-Beweis …');
    const proof = await proveFor(slot, await sha256ToField(payload), 0);
    try {
      await api(base, `/api/games/${game.id}/receivers`, {
        body: { round: game.round, receiverIdx: me.idx, nullifier: slot.nullifier, payload, proof },
      });
      return { kind: 'drawn' };
    } catch (e) {
      if (!(e instanceof ApiRequestError) || e.code !== 'slot_taken') throw e;
      onStatus('Kollision – jemand war schneller, ziehe erneut …');
      game = await api<GameState>(base, `/api/games/${game.id}`);
    }
  }
  throw new Error('Zu viele Kollisionen, bitte später erneut versuchen');
}

export interface Assignment {
  receiverName: string;
  details: DeliveryDetails | null;
}

/** As a sender: find your slot and decrypt who you are gifting to. */
export async function myAssignment(zk: Zk, game: GameState, secret: LocalSecret): Promise<Assignment | null> {
  const own = await myNullifier(zk, secret, game);
  const slot = game.slots.find((s) => s.nullifier === own);
  if (!slot || slot.receiverIdx === null || !slot.payload) return null;
  const receiverName = game.participants.find((p) => p.idx === slot.receiverIdx)?.name ?? '?';
  const keys = secret.rounds[String(game.round)];
  if (!keys) return { receiverName, details: null };
  return { receiverName, details: await decryptPayload(keys, slot.payload) };
}

function randomPick<T>(xs: T[]): T {
  const b = new Uint32Array(1);
  globalThis.crypto.getRandomValues(b);
  return xs[b[0] % xs.length];
}

// ---------------------------------------------------------------------------
// Hybrid encryption: RSA-OAEP-2048 (sender's randomness) wraps an AES-256-GCM key.
// ---------------------------------------------------------------------------

const RSA = { name: 'RSA-OAEP', hash: 'SHA-256' } as const;

export async function generateRsaKeys(): Promise<RoundKeys> {
  const pair = await crypto.subtle.generateKey(
    { ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ['encrypt', 'decrypt'],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
  return { privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey), publicKey: bytesToBase64(spki) };
}

async function encryptFor(slot: PublicSlot, details: DeliveryDetails): Promise<string> {
  const pub = await crypto.subtle.importKey('spki', base64ToBytes(slot.publicKey) as BufferSource, RSA, false, ['encrypt']);
  const aes = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(details));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, plain));
  const rawKey = new Uint8Array(await crypto.subtle.exportKey('raw', aes));
  const wrapped = new Uint8Array(await crypto.subtle.encrypt(RSA, pub, rawKey));
  return JSON.stringify({ v: 1, k: bytesToBase64(wrapped), iv: bytesToBase64(iv), c: bytesToBase64(ct) });
}

async function decryptPayload(keys: RoundKeys, payload: string): Promise<DeliveryDetails> {
  const { k, iv, c } = JSON.parse(payload) as { k: string; iv: string; c: string };
  const priv = await crypto.subtle.importKey('jwk', keys.privateKey, RSA, false, ['decrypt']);
  const rawKey = await crypto.subtle.decrypt(RSA, priv, base64ToBytes(k) as BufferSource);
  const aes = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(iv) as BufferSource }, aes, base64ToBytes(c) as BufferSource);
  return JSON.parse(new TextDecoder().decode(plain)) as DeliveryDetails;
}
