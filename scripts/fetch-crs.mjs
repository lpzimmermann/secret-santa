// Downloads the first CRS_POINTS points of the BN254 structured reference string from the
// Aztec Ignition ceremony (uncompressed, 64 bytes per G1 point) into ./crs.
// The files are committed to the repo, so this is only needed to regenerate them.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CRS_POINTS = 2 ** 15;
const BASE = 'https://aztec-ignition.s3.amazonaws.com/MAIN%20IGNITION/flat';
const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'crs');
mkdirSync(out, { recursive: true });

async function get(url, range) {
  const res = await fetch(url, range ? { headers: { Range: `bytes=0-${range - 1}` } } : {});
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

const g1 = await get(`${BASE}/g1.dat`, CRS_POINTS * 64);
const g2 = await get(`${BASE}/g2.dat`);
if (g1.length !== CRS_POINTS * 64 || g2.length !== 128) throw new Error('unexpected CRS size');
writeFileSync(join(out, 'bn254_g1.dat'), g1);
writeFileSync(join(out, 'bn254_g2.dat'), g2);
console.log(`✓ CRS with ${CRS_POINTS} points written to ${out}`);
