// HTTP API types shared by server and browser.

export type Phase = 'registration' | 'sending' | 'receiving' | 'done';

export interface PublicParticipant {
  idx: number;
  name: string;
  /** Identity commitment (hex), null until the participant has joined. */
  identity: string | null;
  /** Whether this participant has already been assigned as a receiver in the current round. */
  hasSanta: boolean;
}

export interface PublicSlot {
  /** Sender nullifier (hex). */
  nullifier: string;
  /** Sender randomness r = sha256(publicKey) as field (hex). */
  r: string;
  /** Sender RSA-OAEP public key (SPKI, base64). */
  publicKey: string;
  /** Index of the participant who drew this slot, if any. */
  receiverIdx: number | null;
  /** Encrypted delivery details for the sender (JSON string), if any. */
  payload: string | null;
}

export interface GameState {
  id: string;
  name: string;
  budget: string;
  note: string;
  phase: Phase;
  round: number;
  /** Per-game random salt (hex); eventId = H(DOMAIN_EVENT, salt, round). */
  salt: string;
  eventId: string;
  /** Participants Merkle root (hex), fixed when the game starts. */
  root: string | null;
  participants: PublicParticipant[];
  /** Sender slots of the current round, sorted by r (never by submission time). */
  slots: PublicSlot[];
  /** Number of rounds restarted because of an end-game deadlock. */
  restarts: number;
}

export interface CreateGameRequest {
  name: string;
  participants: string[];
  budget?: string;
  note?: string;
}

export interface Invite {
  idx: number;
  name: string;
  token: string;
  joined: boolean;
}

export interface CreateGameResponse {
  id: string;
  adminToken: string;
  invites: Invite[];
}

export interface JoinRequest {
  inviteToken: string;
  identity: string;
}

export interface SenderRequest {
  round: number;
  r: string;
  publicKey: string;
  nullifier: string;
  proof: string;
}

export interface ReceiverRequest {
  round: number;
  receiverIdx: number;
  nullifier: string;
  payload: string;
  proof: string;
}

export interface DeadlockRequest {
  round: number;
  receiverIdx: number;
  nullifier: string;
  proof: string;
}

export interface ApiError {
  error: string;
  code?: 'slot_taken' | 'phase' | 'round' | 'invalid';
}
