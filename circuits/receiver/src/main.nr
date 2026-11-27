// Algorithm 4 – Gift receiver disclosure.
//
// The receiver reveals their identity commitment (the paper's public `address`) and proves
//   * knowledge of the secret behind it,
//   * that their own (private) nullifier differs from the chosen sender's nullifier,
//     i.e. they did not pick their own slot – without revealing which slot is theirs.
//
// `mode = 1` is an extension for the end-game deadlock: if the only slot left is the
// receiver's own, they prove equality instead so the game can be restarted with a fresh
// round (new event id, unlinkable nullifiers). This cannot be abused to reset the game,
// because only the owner of that last slot can produce such a proof.
//
// `payload_hash` binds the encrypted delivery address to the proof.
use zkss_lib::{identity, nullifier};

fn main(
    sk: Field,
    receiver_id: pub Field,
    event_id: pub Field,
    sender_nullifier: pub Field,
    payload_hash: pub Field,
    mode: pub Field,
) {
    assert(identity(sk) == receiver_id, "secret does not match identity");
    let own_nullifier = nullifier(sk, event_id);
    assert(mode * (mode - 1) == 0, "mode must be 0 or 1");
    if mode == 0 {
        assert(own_nullifier != sender_nullifier, "cannot draw yourself");
    } else {
        assert(own_nullifier == sender_nullifier, "not your slot");
    }
    // Anchor the payload hash into the constraint system.
    assert(payload_hash != 0, "payload hash must be non-zero");
}

#[test]
fn test_receiver_ok() {
    main(5, identity(5), 9, 1234, 7, 0);
}

#[test(should_fail_with = "cannot draw yourself")]
fn test_receiver_self() {
    main(5, identity(5), 9, nullifier(5, 9), 7, 0);
}
