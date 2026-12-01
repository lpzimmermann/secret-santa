// End-to-end protocol test: real server, real Noir circuits, real UltraHonk proofs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { buildApp } from '../src/server/app.js';
import { openDb } from '../src/server/db.js';
import { shutdownZk } from '../src/server/zk.js';
import { readCrs } from '../src/server/crs.js';
import type { CreateGameResponse, GameState } from '../src/shared/api.js';
import {
  api,
  ApiRequestError,
  drawReceiver,
  join,
  loadZk,
  myAssignment,
  myNullifier,
  newSecret,
  submitSender,
  syncKeyShares,
  type LocalSecret,
  type Zk,
} from '../src/shared/client.js';
import { NO_PAYLOAD_HASH, base64ToBytes, randomField, toHex } from '../src/shared/protocol.js';

let base = '';
let close: () => Promise<void>;
let zk: Zk;

before(async () => {
  const app = await buildApp({ db: openDb(':memory:') });
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  close = async () => {
    await app.close();
    await shutdownZk();
  };
  zk = await loadZk(() => readCrs());
});

after(async () => close());

const state = (id: string) => api<GameState>(base, `/api/games/${id}`);

async function setupGame(names: string[], exclusions: string[][] = []) {
  const created = await api<CreateGameResponse>(base, '/api/games', { body: { name: 'Test', participants: names, exclusions } });
  const secrets: LocalSecret[] = [];
  for (const inv of created.invites) {
    secrets.push(await join(base, zk, created.id, inv.token, await newSecret(created.id)));
  }
  await api(base, `/api/games/${created.id}/start`, { method: 'POST', body: {}, admin: created.adminToken });
  return { created, secrets };
}

/** Everyone opens the page (key shares get exchanged) and drops their note into the hat. */
async function allSend(id: string, secrets: LocalSecret[]) {
  for (const s of secrets) await syncKeyShares(base, zk, await state(id), s);
  for (let i = 0; i < secrets.length; i++) {
    await submitSender(base, zk, await state(id), secrets[i]);
  }
}

/** Plays a game to the end, restarting on deadlocks. Returns giver name -> receiver name. */
async function playToEnd(id: string, secrets: LocalSecret[]) {
  let restarts = 0;
  for (let guard = 0; guard < 200; guard++) {
    const g = await state(id);
    if (g.phase === 'done') break;
    if (g.phase === 'sending') {
      await allSend(id, secrets);
      continue;
    }
    const i = secrets.findIndex((s) => !g.participants[s.idx].hasSanta);
    const res = await drawReceiver(base, zk, g, secrets[i]);
    if (res.kind === 'restarted') restarts++;
  }
  const g = await state(id);
  assert.equal(g.phase, 'done');
  assert.equal(g.restarts, restarts);
  const result = new Map<string, string>();
  for (const s of secrets) {
    const a = await myAssignment(zk, g, s);
    assert.ok(a, 'every sender has a receiver');
    result.set(s.name, a.receiverName);
  }
  return { result, restarts, game: g };
}

const forced = (target: string) => <T>(xs: T[]) => {
  const hit = xs.find((x) => (x as { nullifier: string }).nullifier === target);
  assert.ok(hit, 'forced slot must be a candidate');
  return hit;
};

test('full game produces a derangement', async () => {
  const names = ['Anna', 'Ben', 'Clara', 'David', 'Emil'];
  const { created, secrets } = await setupGame(names);
  await allSend(created.id, secrets);
  assert.equal((await state(created.id)).phase, 'receiving');
  const { result } = await playToEnd(created.id, secrets);
  for (const [giver, receiver] of result) assert.notEqual(giver, receiver, 'nobody gifts themselves');
  assert.equal(new Set(result.values()).size, names.length, 'assignment is a permutation');
});

test('partners never draw each other', async () => {
  const names = ['Anna', 'Ben', 'Clara', 'David', 'Emil', 'Fiona'];
  const couples = [['Anna', 'Ben'], ['Clara', 'David']];
  const partner = new Map([['Anna', 'Ben'], ['Ben', 'Anna'], ['Clara', 'David'], ['David', 'Clara']]);
  for (let gameNo = 0; gameNo < 3; gameNo++) {
    const { created, secrets } = await setupGame(names, couples);
    const { result } = await playToEnd(created.id, secrets);
    for (const [giver, receiver] of result) {
      assert.notEqual(giver, receiver);
      assert.notEqual(partner.get(giver), receiver, `${giver} must not gift their partner`);
    }
    assert.equal(new Set(result.values()).size, names.length);
  }
});

test('deadlock with only the partner slot left restarts the round', async () => {
  // Anna & Ben are partners. Ben takes Clara's slot, Clara takes David's, David takes Anna's:
  // Anna is left with only Ben's slot.
  const { created, secrets } = await setupGame(['Anna', 'Ben', 'Clara', 'David'], [['Anna', 'Ben']]);
  const [anna, ben, clara, david] = [0, 1, 2, 3];
  await allSend(created.id, secrets);
  let g = await state(created.id);
  const own = await Promise.all(secrets.map((s) => myNullifier(zk, s, g)));
  assert.equal((await drawReceiver(base, zk, g, secrets[ben], undefined, forced(own[clara]))).kind, 'drawn');
  g = await state(created.id);
  assert.equal((await drawReceiver(base, zk, g, secrets[clara], undefined, forced(own[david]))).kind, 'drawn');
  g = await state(created.id);
  assert.equal((await drawReceiver(base, zk, g, secrets[david], undefined, forced(own[anna]))).kind, 'drawn');
  g = await state(created.id);
  assert.equal((await drawReceiver(base, zk, g, secrets[anna])).kind, 'restarted');
  g = await state(created.id);
  assert.equal(g.phase, 'sending');
  assert.equal(g.round, 1);
});

test('the circuit and server refuse a partner draw', async () => {
  const { created, secrets } = await setupGame(['Anna', 'Ben', 'Clara', 'David'], [['Anna', 'Ben']]);
  await allSend(created.id, secrets);
  const g = await state(created.id);
  const benSlot = await myNullifier(zk, secrets[1], g);
  const annaId = g.participants[0].identity!;
  const benId = g.participants[1].identity!;
  const { partnerKeyOf } = await import('../src/shared/protocol.js');
  const benKey = toHex(await partnerKeyOf(zk.hash, BigInt(secrets[1].sk)));
  const zero = toHex(0n);
  // Honest inputs: the circuit itself refuses to prove a draw of the partner's slot.
  await assert.rejects(
    zk.prove('receiver', {
      sk: secrets[0].sk,
      excluded_keys: [benKey, zero, zero, zero],
      receiver_id: annaId,
      event_id: g.eventId,
      sender_nullifier: benSlot,
      payload_hash: toHex(7n),
      mode: zero,
      excluded_ids: [benId, zero, zero, zero],
    }),
  );
  // Cheating by leaving the exclusion out: provable, but the server uses its own exclusion list.
  const proof = await zk.prove('receiver', {
    sk: secrets[0].sk,
    excluded_keys: [zero, zero, zero, zero],
    receiver_id: annaId,
    event_id: g.eventId,
    sender_nullifier: benSlot,
    payload_hash: toHex(NO_PAYLOAD_HASH),
    mode: zero,
    excluded_ids: [zero, zero, zero, zero],
  });
  await assert.rejects(
    api(base, `/api/games/${created.id}/receivers`, { body: { round: 0, receiverIdx: 0, nullifier: benSlot, proof } }),
    /Ungültiger Beweis/,
  );
});

test('exclusions: infeasible setups are rejected, shares are authenticated and verified', async () => {
  await assert.rejects(
    api(base, '/api/games', { body: { name: 'T', participants: ['A', 'B', 'C'], exclusions: [['A', 'B']] } }),
    /keine gültige Verteilung/,
  );
  await assert.rejects(
    api(base, '/api/games', { body: { name: 'T', participants: ['A', 'B', 'C'], exclusions: [['A', 'X']] } }),
    /nicht in der Teilnehmerliste/,
  );
  const ok = await api<CreateGameResponse>(base, '/api/games', {
    body: { name: 'T', participants: ['A', 'B', 'C', 'D'], exclusions: [['A', 'B']] },
  });
  assert.ok(ok.successRate > 0 && ok.successRate <= 1);

  const { created, secrets } = await setupGame(['Anna', 'Ben', 'Clara', 'David'], [['Anna', 'Ben']]);
  const g = await state(created.id);
  const share = (from: number, to: number, participantToken: string, ciphertext = 'AAAA') =>
    api(base, `/api/games/${created.id}/shares`, { body: { from, to, participantToken, ciphertext } });
  await assert.rejects(share(1, 0, 'wrong-token'), /Nicht berechtigt/);
  await assert.rejects(share(2, 0, secrets[2].participantToken), /Kein Ausschluss/);
  // Ben (authenticated) uploads garbage for Anna: Anna's client rejects it as "missing key".
  const fake = await crypto.subtle.importKey('spki', base64ToBytes(g.participants[0].exchangeKey!) as BufferSource, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const garbage = new Uint8Array(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, fake, new TextEncoder().encode(toHex(randomField()))));
  const { bytesToBase64 } = await import('../src/shared/protocol.js');
  await share(1, 0, secrets[1].participantToken, bytesToBase64(garbage));
  await syncKeyShares(base, zk, await state(created.id), secrets[0]);
  for (let i = 0; i < 4; i++) await submitSender(base, zk, await state(created.id), secrets[i]);
  await assert.rejects(
    drawReceiver(base, zk, await state(created.id), secrets[0]),
    /Partner-Schlüssel von Ben/,
  );
  // Ben opens the page again with a real share... his client skips because one exists; re-upload explicitly.
  const { partnerKeyOf } = await import('../src/shared/protocol.js');
  const realK = toHex(await partnerKeyOf(zk.hash, BigInt(secrets[1].sk)));
  const real = new Uint8Array(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, fake, new TextEncoder().encode(realK)));
  await share(1, 0, secrets[1].participantToken, bytesToBase64(real));
  const res = await drawReceiver(base, zk, await state(created.id), secrets[0]);
  assert.ok(res.kind === 'drawn' || res.kind === 'restarted');
});

test('deadlock (last receiver only has own slot) restarts the round', async () => {
  const { created, secrets } = await setupGame(['A', 'B', 'C']);
  await allSend(created.id, secrets);
  let g = await state(created.id);
  const own = await Promise.all(secrets.map((s) => myNullifier(zk, s, g)));
  // Force: A takes B's slot, B takes A's slot -> C is left with only C's own slot.
  assert.equal((await drawReceiver(base, zk, g, secrets[0], undefined, forced(own[1]))).kind, 'drawn');
  g = await state(created.id);
  assert.equal((await drawReceiver(base, zk, g, secrets[1], undefined, forced(own[0]))).kind, 'drawn');
  g = await state(created.id);
  assert.equal((await drawReceiver(base, zk, g, secrets[2])).kind, 'restarted');
  g = await state(created.id);
  assert.equal(g.phase, 'sending');
  assert.equal(g.round, 1);
  assert.equal(g.slots.length, 0);
  // New round, new nullifiers (unlinkable to the aborted round).
  const own2 = await myNullifier(zk, secrets[2], g);
  assert.notEqual(own2, own[2]);
});

test('server rejects double entries, forged proofs and wrong public inputs', async () => {
  const { created, secrets } = await setupGame(['X', 'Y', 'Z']);
  const g = await state(created.id);
  await submitSender(base, zk, g, secrets[0]);

  // Same participant again with a new key: same nullifier -> rejected (client short-circuits, so go raw).
  const nullifier = await myNullifier(zk, secrets[0], g);
  await assert.rejects(
    api(base, `/api/games/${created.id}/senders`, {
      body: { round: 0, r: toHex(1n), nullifier, proof: 'AA==' },
    }),
    (e: ApiRequestError) => e.status === 400 || e.status === 409,
  );

  // A non-participant (random secret) cannot produce a valid sender proof.
  const outsider = { ...secrets[1], sk: toHex(randomField()) };
  await assert.rejects(submitSender(base, zk, g, outsider), /nicht registriert/);

  // Replaying a valid proof with a different r must fail verification.
  let captured: Record<string, unknown> | null = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (String(url).endsWith('/senders')) {
      captured = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ error: 'intercepted' }), { status: 418 });
    }
    return realFetch(url, init);
  }) as typeof fetch;
  await assert.rejects(submitSender(base, zk, g, secrets[1]));
  globalThis.fetch = realFetch;
  const cap = captured as unknown as Record<string, unknown>;
  assert.ok(cap);
  // Same proof, but a different r (e.g. a relayer swapping notes) -> rejected.
  const forged = { ...cap, r: toHex(randomField()) };
  await assert.rejects(api(base, `/api/games/${created.id}/senders`, { body: forged }), /Ungültiger Beweis/);
  // Same proof, but someone else's nullifier -> rejected.
  const forged2 = { ...cap, nullifier: toHex(randomField()) };
  await assert.rejects(api(base, `/api/games/${created.id}/senders`, { body: forged2 }), /Ungültiger Beweis/);
  // The untouched captured request is still valid.
  await api(base, `/api/games/${created.id}/senders`, { body: cap });
});

test('nobody can draw before every note is in the hat', async () => {
  const { created, secrets } = await setupGame(['P', 'Q', 'R', 'S']);
  for (const s of secrets) await syncKeyShares(base, zk, await state(created.id), s);
  for (const s of secrets.slice(0, 3)) await submitSender(base, zk, await state(created.id), s);
  let g = await state(created.id);
  assert.equal(g.phase, 'sending');
  assert.equal(g.slots.length, 3);
  await assert.rejects(drawReceiver(base, zk, g, secrets[0]), /erst, wenn alle Lose im Hut sind/);
  // Bypassing the client: the server refuses too.
  await assert.rejects(
    api(base, `/api/games/${created.id}/receivers`, { body: { round: 0, receiverIdx: 0, nullifier: g.slots[0].nullifier, proof: 'AA==' } }),
    /erst, wenn alle Lose im Hut sind/,
  );
  await submitSender(base, zk, await state(created.id), secrets[3]);
  g = await state(created.id);
  assert.equal(g.phase, 'receiving');
  assert.equal((await drawReceiver(base, zk, g, secrets[0])).kind, 'drawn');
});

test('invites are single use and registration closes on start', async () => {
  const created = await api<CreateGameResponse>(base, '/api/games', { body: { name: 'T', participants: ['a', 'b', 'c'] } });
  await join(base, zk, created.id, created.invites[0].token, await newSecret(created.id));
  await assert.rejects(join(base, zk, created.id, created.invites[0].token, await newSecret(created.id)), /bereits verwendet/);
  await assert.rejects(api(base, `/api/games/${created.id}/start`, { method: 'POST', body: {}, admin: created.adminToken }), /Noch nicht beigetreten/);
  await assert.rejects(api(base, `/api/games/${created.id}/start`, { method: 'POST', body: {}, admin: 'nope' }), /Admin/);
});

test('a participant cannot produce a proof for drawing their own slot', async () => {
  const { created, secrets } = await setupGame(['P', 'Q', 'R']);
  await allSend(created.id, secrets);
  const g = await state(created.id);
  const own = await myNullifier(zk, secrets[0], g);
  const identity = g.participants[0].identity!;
  await assert.rejects(
    zk.prove('receiver', {
      sk: secrets[0].sk,
      receiver_id: identity,
      event_id: g.eventId,
      sender_nullifier: own,
      payload_hash: toHex(5n),
      mode: toHex(0n),
      excluded_keys: [toHex(0n), toHex(0n), toHex(0n), toHex(0n)],
      excluded_ids: [toHex(0n), toHex(0n), toHex(0n), toHex(0n)],
    }),
  );
});
