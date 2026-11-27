// Compiles the Noir circuits with the WASM compiler and writes JSON artifacts
// (ACIR bytecode, ABI and verification key) to src/shared/circuits/.
// Requires network access to the Barretenberg CRS only the first time (cached in ~/.bb-crs).
import { compile_program, createFileManager } from '@noir-lang/noir_wasm';
import { Barretenberg, UltraHonkBackend } from '@aztec/bb.js';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const circuits = ['sender', 'receiver'];
const api = await Barretenberg.new({ threads: 1 });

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
