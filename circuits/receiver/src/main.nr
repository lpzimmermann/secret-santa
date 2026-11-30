// Algorithm 4 – Gift receiver disclosure, extended with exclusions (e.g. partners).
//
// The receiver reveals their identity commitment (the paper's public `address`) and proves
//   * knowledge of the secret behind it,
//   * that the chosen sender slot is neither their own nor one of an excluded person's
//     (`excluded_ids`, set by the server from the public exclusion list; 0 = unused).
// Which slot is whose stays hidden: the receiver only proves inequality of nullifiers.
// For each excluded person the receiver needs that person's partner key `k` (shared
// between partners), and the circuit checks it really belongs to the excluded identity.
//
// `mode = 1` handles the end-game deadlock: the receiver proves that a slot IS forbidden
// for them (own or excluded). If every remaining slot is forbidden, the round restarts.
//
// `payload_hash` binds the encrypted delivery details to the proof.
use zkss_lib::{
    identity, identity_of_key, MAX_EXCLUSIONS, nullifier, nullifier_of_key, partner_key,
};

fn main(
    sk: Field,
    excluded_keys: [Field; MAX_EXCLUSIONS],
    receiver_id: pub Field,
    event_id: pub Field,
    sender_nullifier: pub Field,
    payload_hash: pub Field,
    mode: pub Field,
    excluded_ids: pub [Field; MAX_EXCLUSIONS],
) {
    assert(identity(sk) == receiver_id, "secret does not match identity");
    assert(mode * (mode - 1) == 0, "mode must be 0 or 1");
    assert(payload_hash != 0, "payload hash must be non-zero");

    // forbidden <=> product of differences is zero (a field has no zero divisors).
    let mut product = nullifier(sk, event_id) - sender_nullifier;
    for i in 0..MAX_EXCLUSIONS {
        if excluded_ids[i] != 0 {
            assert(identity_of_key(excluded_keys[i]) == excluded_ids[i], "wrong partner key");
            product *= nullifier_of_key(excluded_keys[i], event_id) - sender_nullifier;
        }
    }
    if mode == 0 {
        assert(product != 0, "cannot draw yourself or an excluded person");
    } else {
        assert(product == 0, "slot is not forbidden for you");
    }
}

#[test]
fn test_receiver_ok() {
    let partner = partner_key(77);
    main(5, [partner, 0, 0, 0], identity(5), 9, 1234, 7, 0, [identity_of_key(partner), 0, 0, 0]);
}

#[test(should_fail_with = "cannot draw yourself or an excluded person")]
fn test_receiver_self() {
    main(5, [0; MAX_EXCLUSIONS], identity(5), 9, nullifier(5, 9), 7, 0, [0; MAX_EXCLUSIONS]);
}

#[test(should_fail_with = "cannot draw yourself or an excluded person")]
fn test_receiver_partner() {
    let partner = partner_key(77);
    main(5, [partner, 0, 0, 0], identity(5), 9, nullifier(77, 9), 7, 0, [identity_of_key(partner), 0, 0, 0]);
}

#[test(should_fail_with = "wrong partner key")]
fn test_receiver_wrong_key() {
    main(5, [partner_key(1), 0, 0, 0], identity(5), 9, 1234, 7, 0, [identity(77), 0, 0, 0]);
}

#[test]
fn test_deadlock_partner_slot() {
    let partner = partner_key(77);
    main(5, [partner, 0, 0, 0], identity(5), 9, nullifier(77, 9), 1, 1, [identity_of_key(partner), 0, 0, 0]);
}
