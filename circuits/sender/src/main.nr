// Algorithm 3 – Gift sender determination.
//
// Proves, without revealing who the prover is, that
//   * the prover is a registered participant (membership in the participants tree),
//   * `nullifier` is the prover's unique nullifier for this event (prevents double entries),
//   * the proof is bound to the randomness `r` (hash of the prover's RSA public key).
use zkss_lib::{identity, merkle_root, nullifier as derive_nullifier, TREE_DEPTH};

fn main(
    sk: Field,
    leaf_index: Field,
    siblings: [Field; TREE_DEPTH],
    root: pub Field,
    event_id: pub Field,
    r: pub Field,
    nullifier: pub Field,
) {
    let id = identity(sk);
    assert(merkle_root(id, leaf_index, siblings) == root, "not a registered participant");
    assert(derive_nullifier(sk, event_id) == nullifier, "invalid nullifier");
    // Anchor from the paper ("r = r * r"): constrain r so the proof is bound to it.
    assert(r != 0, "randomness must be non-zero");
}

#[test]
fn test_sender() {
    let sk = 12345;
    let mut siblings = [0; TREE_DEPTH];
    siblings[0] = 777;
    let root = merkle_root(identity(sk), 0, siblings);
    main(sk, 0, siblings, root, 42, 99, derive_nullifier(sk, 42));
}
