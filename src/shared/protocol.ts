// Protocol primitives shared by server and browser.
// All hashes mirror circuits/zkss_lib/src/lib.nr exactly (Poseidon2 via Barretenberg).

export const TREE_DEPTH = 6;
export const MAX_PARTICIPANTS = 2 ** TREE_DEPTH;
export const MIN_PARTICIPANTS = 3;
/** Maximum number of excluded people per participant (fixed circuit size). */
export const MAX_EXCLUSIONS = 4;

export const DOMAIN_ID = 1n;
export const DOMAIN_NULL = 2n;
export const DOMAIN_NODE = 3n;
export const DOMAIN_EVENT = 4n;
export const DOMAIN_KEY = 5n;

/** Scalar field modulus of BN254 (the field Noir/Barretenberg circuits work in). */
export const FIELD_MODULUS = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

/** Hash function over field elements: Poseidon2 sponge as in Barretenberg's poseidon2Hash. */
export type Hasher = (inputs: bigint[]) => Promise<bigint>;

// ---------------------------------------------------------------------------
// Field encoding helpers
// ---------------------------------------------------------------------------

export function toHex(x: bigint): string {
  return '0x' + x.toString(16).padStart(64, '0');
}

export function fromHex(s: string): bigint {
  if (typeof s !== 'string' || !/^0x[0-9a-fA-F]{1,64}$/.test(s)) throw new Error('invalid field element');
  const x = BigInt(s);
  if (x >= FIELD_MODULUS) throw new Error('field element out of range');
  return x;
}

export function isFieldHex(s: unknown): s is string {
  try {
    fromHex(s as string);
    return true;
  } catch {
    return false;
  }
}

export function fieldToBytes(x: bigint): Uint8Array {
  const b = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) {
    b[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return b;
}

export function bytesToField(b: Uint8Array): bigint {
  let x = 0n;
  for (const byte of b) x = (x << 8n) | BigInt(byte);
  return x;
}

export function randomField(): bigint {
  // 31 random bytes are always < modulus and carry 248 bits of entropy.
  const b = new Uint8Array(31);
  globalThis.crypto.getRandomValues(b);
  return bytesToField(b);
}

/** sha256(data) reduced into the field; used to commit to RSA keys and encrypted payloads. */
export async function sha256ToField(data: Uint8Array | string): Promise<bigint> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes as BufferSource));
  const x = bytesToField(digest) % FIELD_MODULUS;
  return x === 0n ? 1n : x;
}

export function base64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

// ---------------------------------------------------------------------------
// Protocol values
// ---------------------------------------------------------------------------

/**
 * Partner key k = H(DOMAIN_KEY, sk). Shared only with excluded partners: it lets them compute
 * your nullifiers, but every proof made in your name still requires sk.
 */
export const partnerKeyOf = (h: Hasher, sk: bigint) => h([DOMAIN_KEY, sk]);

/** The paper's `address`: a public identity commitment, id = H(DOMAIN_ID, k). */
export const identityOfKey = (h: Hasher, k: bigint) => h([DOMAIN_ID, k]);
export const identityOf = async (h: Hasher, sk: bigint) => identityOfKey(h, await partnerKeyOf(h, sk));

/** The paper's `null = hash(sig)`: deterministic per (key, event). */
export const nullifierOfKey = (h: Hasher, k: bigint, eventId: bigint) => h([DOMAIN_NULL, k, eventId]);
export const nullifierOf = async (h: Hasher, sk: bigint, eventId: bigint) =>
  nullifierOfKey(h, await partnerKeyOf(h, sk), eventId);

/** Unique event id per game and round (the paper's contract address || nonce). */
export const eventIdOf = (h: Hasher, gameSalt: bigint, round: number) => h([DOMAIN_EVENT, gameSalt, BigInt(round)]);

/** Fixed-depth binary Merkle tree over identity commitments (empty leaves are 0). */
export async function buildTree(h: Hasher, leaves: bigint[]): Promise<bigint[][]> {
  if (leaves.length > MAX_PARTICIPANTS) throw new Error('too many participants');
  const levels: bigint[][] = [];
  let level = Array.from({ length: MAX_PARTICIPANTS }, (_, i) => leaves[i] ?? 0n);
  levels.push(level);
  for (let d = 0; d < TREE_DEPTH; d++) {
    const next: bigint[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(await h([DOMAIN_NODE, level[i], level[i + 1]]));
    levels.push(next);
    level = next;
  }
  return levels;
}

export const treeRoot = (levels: bigint[][]) => levels[TREE_DEPTH][0];

export function merklePath(levels: bigint[][], index: number): bigint[] {
  const siblings: bigint[] = [];
  let i = index;
  for (let d = 0; d < TREE_DEPTH; d++) {
    siblings.push(levels[d][i ^ 1]);
    i >>= 1;
  }
  return siblings;
}

// ---------------------------------------------------------------------------
// Public inputs, in the order declared by the circuits.
// ---------------------------------------------------------------------------

export function senderPublicInputs(p: { root: bigint; eventId: bigint; r: bigint; nullifier: bigint }): string[] {
  return [p.root, p.eventId, p.r, p.nullifier].map(toHex);
}

export function receiverPublicInputs(p: {
  receiverId: bigint;
  eventId: bigint;
  senderNullifier: bigint;
  payloadHash: bigint;
  mode: 0 | 1;
  excludedIds: bigint[];
}): string[] {
  return [p.receiverId, p.eventId, p.senderNullifier, p.payloadHash, BigInt(p.mode), ...padExcluded(p.excludedIds)].map(
    toHex,
  );
}

export function padExcluded<T extends bigint | string>(ids: T[], zero: T = 0n as T): T[] {
  if (ids.length > MAX_EXCLUSIONS) throw new Error('too many exclusions');
  return [...ids, ...Array<T>(MAX_EXCLUSIONS - ids.length).fill(zero)];
}

// ---------------------------------------------------------------------------
// Exclusions (e.g. partners must not draw each other)
// ---------------------------------------------------------------------------

/** Symmetric exclusion pairs [a, b] with a < b, by participant index. */
export type ExclusionPair = [number, number];

/** Indices excluded for participant `idx`. */
export function excludedFor(pairs: ExclusionPair[], idx: number): number[] {
  return pairs
    .flatMap(([a, b]) => (a === idx ? [b] : b === idx ? [a] : []))
    .sort((x, y) => x - y);
}

/** Whether some valid assignment exists: a permutation without fixed points and excluded pairs. */
export function assignmentExists(n: number, pairs: ExclusionPair[]): boolean {
  const forbidden = new Set(pairs.flatMap(([a, b]) => [`${a}:${b}`, `${b}:${a}`]));
  const allowed = (giver: number, receiver: number) => giver !== receiver && !forbidden.has(`${giver}:${receiver}`);
  // Bipartite matching givers -> receivers (Kuhn's algorithm).
  const matchOfReceiver = new Array<number>(n).fill(-1);
  const tryAssign = (giver: number, seen: boolean[]): boolean => {
    for (let r = 0; r < n; r++) {
      if (!allowed(giver, r) || seen[r]) continue;
      seen[r] = true;
      if (matchOfReceiver[r] < 0 || tryAssign(matchOfReceiver[r], seen)) {
        matchOfReceiver[r] = giver;
        return true;
      }
    }
    return false;
  };
  for (let g = 0; g < n; g++) if (!tryAssign(g, new Array<boolean>(n).fill(false))) return false;
  return true;
}

/**
 * Estimates how often a round completes without a restart, simulating the real process:
 * receivers draw in random order, each uniformly among slots allowed for them.
 */
export function estimateSuccessRate(n: number, pairs: ExclusionPair[], runs = 2000): number {
  const forbidden = new Set(pairs.flatMap(([a, b]) => [`${a}:${b}`, `${b}:${a}`]));
  let ok = 0;
  for (let run = 0; run < runs; run++) {
    const open = new Set(Array.from({ length: n }, (_, i) => i)); // slot i belongs to participant i
    const order = Array.from({ length: n }, (_, i) => i).sort(() => Math.random() - 0.5);
    let stuck = false;
    for (const receiver of order) {
      const candidates = [...open].filter((s) => s !== receiver && !forbidden.has(`${s}:${receiver}`));
      if (!candidates.length) {
        stuck = true;
        break;
      }
      open.delete(candidates[Math.floor(Math.random() * candidates.length)]);
    }
    if (!stuck) ok++;
  }
  return ok / runs;
}

/**
 * Value of the receiver circuit's `payload_hash` input. The circuit can bind an encrypted payload
 * (e.g. a delivery address) to the draw; this app hands over gifts in person, so it is fixed.
 */
export const NO_PAYLOAD_HASH = 1n;
