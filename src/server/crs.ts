import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CrsData } from '../shared/client.js';

/** Directory with bn254_g1.dat / bn254_g2.dat (see scripts/fetch-crs.mjs). */
export function crsDir(): string {
  if (process.env.CRS_DIR) return resolve(process.env.CRS_DIR);
  // src/server -> repo root; dist/server/server -> repo root
  const here = dirname(fileURLToPath(import.meta.url));
  for (const up of ['../..', '../../..']) {
    const dir = join(here, up, 'crs');
    try {
      readFileSync(join(dir, 'bn254_g2.dat'));
      return dir;
    } catch {
      /* try next */
    }
  }
  return resolve('crs');
}

export async function readCrs(dir = crsDir()): Promise<CrsData> {
  return {
    g1: new Uint8Array(readFileSync(join(dir, 'bn254_g1.dat'))),
    g2: new Uint8Array(readFileSync(join(dir, 'bn254_g2.dat'))),
  };
}
