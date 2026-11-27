import { Barretenberg, BackendType, UltraHonkVerifierBackend } from '@aztec/bb.js';
import { readCrs } from './crs.js';
import { circuits, PROOF_OPTIONS, type CircuitName } from '../shared/circuits.js';
import { base64ToBytes, bytesToField, fieldToBytes, type Hasher } from '../shared/protocol.js';

let apiPromise: Promise<Barretenberg> | null = null;

function api(): Promise<Barretenberg> {
  // WASM backend + our own CRS: no native binary and no network access needed at runtime.
  apiPromise ??= (async () => {
    const bb = await Barretenberg.new({ threads: 1, backend: BackendType.Wasm, skipSrsInit: true });
    const { g1, g2 } = await readCrs();
    // Verification only needs the first G1 point and the G2 point.
    await bb.srsInitSrs({ pointsBuf: g1.subarray(0, 64), numPoints: 1, g2Point: g2 });
    return bb;
  })();
  return apiPromise;
}

export const hasher: Hasher = async (inputs) => {
  const bb = await api();
  const { hash } = await bb.poseidon2Hash({ inputs: inputs.map(fieldToBytes) });
  return bytesToField(hash);
};

const vks: Record<CircuitName, Uint8Array> = {
  sender: base64ToBytes(circuits.sender.vk),
  receiver: base64ToBytes(circuits.receiver.vk),
};

/**
 * Verifies a proof against public inputs computed by the server itself.
 * Never trust public inputs supplied by the client.
 */
export async function verify(circuit: CircuitName, proofB64: string, publicInputs: string[]): Promise<boolean> {
  let proof: Uint8Array;
  try {
    proof = base64ToBytes(proofB64);
  } catch {
    return false;
  }
  if (proof.length === 0 || proof.length > 64 * 1024) return false;
  try {
    const verifier = new UltraHonkVerifierBackend(await api());
    return await verifier.verifyProof({ proof, publicInputs, verificationKey: vks[circuit] }, PROOF_OPTIONS);
  } catch {
    return false;
  }
}

export async function shutdownZk() {
  if (apiPromise) await (await apiPromise).destroy();
  apiPromise = null;
}
