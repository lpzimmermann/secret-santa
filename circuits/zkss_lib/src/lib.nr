// Shared primitives for the ZK Secret Santa circuits.
//
// Mapping to the paper (arXiv:2501.06515, Section 3.1 "EdDSA variant"):
//   address              -> identity commitment  id  = H(DOMAIN_ID, k),  k = H(DOMAIN_KEY, sk)
//   ecrecover(sig, ...)  -> knowledge of sk with H(DOMAIN_ID, H(DOMAIN_KEY, sk)) == id
//   null = hash(sig)     -> null = H(DOMAIN_NULL, k, eventId)
// The nullifier is a deterministic function of the secret and the event, exactly like a
// deterministic signature over (address || eventId), so the signature-commitment step of
// the ECDSA variant is not needed.
//
// Extension (exclusions, e.g. partners): `k` is a "partner key". Sharing it lets a partner
// compute your nullifiers (and so exclude your slot when drawing), but proofs that act in
// your name always require `sk`, which is never shared.

pub global TREE_DEPTH: u32 = 6; // up to 64 participants
pub global MAX_EXCLUSIONS: u32 = 4; // excluded people per participant
pub global DOMAIN_ID: Field = 1;
pub global DOMAIN_NULL: Field = 2;
pub global DOMAIN_NODE: Field = 3;
pub global DOMAIN_KEY: Field = 5;

// Poseidon2 sponge (rate 3, capacity 1, IV = len * 2^64), identical to
// Barretenberg's `poseidon2Hash`, so the JS side can use bb.js to compute the same values.
pub fn hash<let N: u32>(input: [Field; N]) -> Field {
    let mut state: [Field; 4] = [0, 0, 0, (N as Field) * 18446744073709551616];
    let mut cache: [Field; 3] = [0, 0, 0];
    let mut cache_size: u32 = 0;
    for i in 0..N {
        if cache_size == 3 {
            for j in 0..3 {
                state[j] += cache[j];
            }
            state = std::hash::poseidon2_permutation(state);
            cache = [input[i], 0, 0];
            cache_size = 1;
        } else {
            cache[cache_size] = input[i];
            cache_size += 1;
        }
    }
    for j in 0..3 {
        if j < cache_size {
            state[j] += cache[j];
        }
    }
    state = std::hash::poseidon2_permutation(state);
    state[0]
}

pub fn partner_key(sk: Field) -> Field {
    hash([DOMAIN_KEY, sk])
}

pub fn identity_of_key(k: Field) -> Field {
    hash([DOMAIN_ID, k])
}

pub fn nullifier_of_key(k: Field, event_id: Field) -> Field {
    hash([DOMAIN_NULL, k, event_id])
}

pub fn identity(sk: Field) -> Field {
    identity_of_key(partner_key(sk))
}

pub fn nullifier(sk: Field, event_id: Field) -> Field {
    nullifier_of_key(partner_key(sk), event_id)
}

// merkleVerify(leaf, path, root): recomputes the root from a leaf and its sibling path.
pub fn merkle_root(leaf: Field, index: Field, siblings: [Field; TREE_DEPTH]) -> Field {
    let bits: [bool; TREE_DEPTH] = index.to_le_bits();
    let mut node = leaf;
    for i in 0..TREE_DEPTH {
        let sibling = siblings[i];
        node = if bits[i] {
            hash([DOMAIN_NODE, sibling, node])
        } else {
            hash([DOMAIN_NODE, node, sibling])
        };
    }
    node
}
