import senderArtifact from './circuits/sender.json' with { type: 'json' };
import receiverArtifact from './circuits/receiver.json' with { type: 'json' };

export interface CircuitArtifact {
  name: string;
  noir_version: string;
  abi: unknown;
  bytecode: string;
  /** Verification key, base64. */
  vk: string;
}

export const circuits = {
  sender: senderArtifact as CircuitArtifact,
  receiver: receiverArtifact as CircuitArtifact,
};

export type CircuitName = keyof typeof circuits;

/** Proof system options; must be identical for proving, vk generation and verification. */
export const PROOF_OPTIONS = { verifierTarget: 'noir-recursive' } as const;
