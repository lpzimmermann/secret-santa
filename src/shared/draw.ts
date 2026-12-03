export const MIN_PARTICIPANTS = 3;
export const MAX_PARTICIPANTS = 100;

/** Symmetric exclusion pair [a, b] with a < b, by participant index: a and b never draw each other. */
export type ExclusionPair = [number, number];

/** assignment[giver] = receiver */
export type Assignment = number[];

const forbiddenSet = (pairs: ExclusionPair[]) => new Set(pairs.flatMap(([a, b]) => [`${a}:${b}`, `${b}:${a}`]));

export function isValidAssignment(assignment: Assignment, pairs: ExclusionPair[]): boolean {
  const n = assignment.length;
  const forbidden = forbiddenSet(pairs);
  if (new Set(assignment).size !== n) return false;
  return assignment.every((r, g) => Number.isInteger(r) && r >= 0 && r < n && r !== g && !forbidden.has(`${g}:${r}`));
}

/** Finds a valid assignment if one exists (bipartite matching, Kuhn), trying candidates in the given order. */
function match(n: number, pairs: ExclusionPair[], order: (g: number) => number[]): Assignment | null {
  const forbidden = forbiddenSet(pairs);
  const giverOf = new Array<number>(n).fill(-1);
  const tryAssign = (g: number, seen: boolean[]): boolean => {
    for (const r of order(g)) {
      if (r === g || forbidden.has(`${g}:${r}`) || seen[r]) continue;
      seen[r] = true;
      if (giverOf[r] < 0 || tryAssign(giverOf[r], seen)) {
        giverOf[r] = g;
        return true;
      }
    }
    return false;
  };
  for (let g = 0; g < n; g++) if (!tryAssign(g, new Array<boolean>(n).fill(false))) return null;
  const assignment = new Array<number>(n);
  giverOf.forEach((g, r) => (assignment[g] = r));
  return assignment;
}

export function assignmentExists(n: number, pairs: ExclusionPair[]): boolean {
  return match(n, pairs, () => Array.from({ length: n }, (_, i) => i)) !== null;
}

/** Uniform random integer in [0, max). */
export type Rng = (max: number) => number;

const defaultRng: Rng = (max) => {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  do crypto.getRandomValues(buf);
  while (buf[0] >= limit);
  return buf[0] % max;
};

function shuffled(n: number, rng: Rng): number[] {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = rng(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Draws a random valid assignment: nobody draws themselves or someone they are excluded from.
 * Rejection sampling of random permutations gives every valid assignment the same chance; for very
 * restrictive exclusions it falls back to a randomised matching. Returns null if none exists.
 */
export function drawAssignment(n: number, pairs: ExclusionPair[], rng: Rng = defaultRng): Assignment | null {
  if (!assignmentExists(n, pairs)) return null;
  for (let attempt = 0; attempt < 20_000; attempt++) {
    const p = shuffled(n, rng);
    if (isValidAssignment(p, pairs)) return p;
  }
  return match(n, pairs, () => shuffled(n, rng));
}

/** Indices excluded for participant `idx`. */
export function excludedFor(pairs: ExclusionPair[], idx: number): number[] {
  return pairs.flatMap(([a, b]) => (a === idx ? [b] : b === idx ? [a] : [])).sort((x, y) => x - y);
}

/** One group per line ("Anna & Ben", "Anna, Ben", "Anna und Ben"); nobody in a group draws another. */
export function parseGroups(text: string): string[][] {
  return text
    .split('\n')
    .map((line) => line.split(/,|&|\+|\bund\b/i).map((s) => s.trim()).filter(Boolean))
    .filter((g) => g.length > 0);
}
