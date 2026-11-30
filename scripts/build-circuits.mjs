// Compiles the Noir circuits with the WASM compiler and writes JSON artifacts
// (ACIR bytecode, ABI and verification key) to src/shared/circuits/.
// Uses the CRS shipped in ./crs, so no network access is needed.
import { compile_program, createFileManager } from '@noir-lang/noir_wasm';
import { Barretenberg, BackendType, UltraHonkBackend } from '@aztec/bb.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const circuits = ['sender', 'receiver'];
const api = await Barretenberg.new({ threads: 1, backend: BackendType.Wasm, skipSrsInit: true });
const g1 = new Uint8Array(readFileSync(join(root, 'crs/bn254_g1.dat')));
const g2 = new Uint8Array(readFileSync(join(root, 'crs/bn254_g2.dat')));
await api.srsInitSrs({ pointsBuf: g1, numPoints: g1.length / 64, g2Point: g2 });

for (const name of circuits) {
  const fm = createFileManager('/');
  const { program } = await compile_program(fm, join(root, 'circuits', name), () => {}, () => {});
  const backend = new UltraHonkBackend(program.bytecode, api);
  const vk = await backend.getVerificationKey({ verifierTarget: 'noir-recursive' });
  const artifact = {
    name,
    noir_version: program.noir_version,
    abi: program.abi,
    bytecode: program.bytecode,
    vk: Buffer.from(vk).toString('base64'),
  };
  const out = join(root, 'src/shared/circuits', `${name}.json`);
  writeFileSync(out, JSON.stringify(artifact));
  console.log(`✓ ${name}: ${program.bytecode.length} bytes bytecode, vk ${vk.length} bytes -> ${out}`);
}
await api.destroy();
