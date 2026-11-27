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
  generateRsaKeys,
  join,
  loadZk,
  myAssignment,
  myNullifier,
  newSecret,
  submitSender,
  type LocalSecret,
  type Zk,
} from '../src/shared/client.js';
import { base64ToBytes, randomField, sha256ToField, toHex } from '../src/shared/protocol.js';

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

async function setupGame(names: string[]) {
  const created = await api<CreateGameResponse>(base, '/api/games', { body: { name: 'Test', participants: names } });
  const secrets: LocalSecret[] = [];
  for (const inv of created.invites) {
    const s = newSecret(created.id, inv.idx, inv.name);
    await join(base, zk, created.id, inv.token, s);
    secrets.push(s);
  }
  await api(base, `/api/games/${created.id}/start`, { method: 'POST', body: {}, admin: created.adminToken });
  return { created, secrets };
}

async function allSend(id: string, secrets: LocalSecret[]) {
  for (let i = 0; i < secrets.length; i++) {
    await submitSender(base, zk, await state(id), secrets[i], (s) => (secrets[i] = s));
  }
}

test('full game produces a derangement and delivers encrypted addresses', async () => {
  const names = ['Anna', 'Ben', 'Clara', 'David', 'Emil'];
  const { created, secrets } = await setupGame(names);
  await allSend(created.id, secrets);
  assert.equal((await state(created.id)).phase, 'receiving');

  let restarts = 0;
  for (let guard = 0; guard < 50; guard++) {
    const g = await state(created.id);
    if (g.phase === 'done') break;
    if (g.phase === 'sending') {
      await allSend(created.id, secrets);
      continue;
    }
    const i = secrets.findIndex((s) => !g.participants[s.idx].hasSanta);
    const res = await drawReceiver(base, zk, g, secrets[i], { address: `Straße ${i}`, wishes: `Wunsch ${i}` });
    if (res.kind === 'restarted') restarts++;
  }

  const g = await state(created.id);
  assert.equal(g.phase, 'done');
  assert.equal(g.restarts, restarts);
  const receivers = new Set<number>();
  for (const s of secrets) {
    const a = await myAssignment(zk, g, s);
    assert.ok(a, 'every sender has a receiver');
    assert.notEqual(a.receiverName, s.name, 'nobody gifts themselves');
    const rIdx = names.indexOf(a.receiverName);
    receivers.add(rIdx);
    assert.deepEqual(a.details, { address: `Straße ${rIdx}`, wishes: `Wunsch ${rIdx}` });
  }
  assert.equal(receivers.size, names.length, 'assignment is a permutation');
});

test('deadlock (last receiver only has own slot) restarts the round', async () => {
  const { created, secrets } = await setupGame(['A', 'B', 'C']);
  await allSend(created.id, secrets);
  let g = await state(created.id);
  const own = await Promise.all(secrets.map((s) => myNullifier(zk, s, g)));
  // Force: A takes B's slot, B takes A's slot -> C is left with only C's own slot.
  const forced = (target: string) => <T>(xs: T[]) => xs.find((x) => (x as { nullifier: string }).nullifier === target)!;
  assert.equal((await drawReceiver(base, zk, g, secrets[0], { address: 'a', wishes: '' }, undefined, forced(own[1]))).kind, 'drawn');
  g = await state(created.id);
  assert.equal((await drawReceiver(base, zk, g, secrets[1], { address: 'b', wishes: '' }, undefined, forced(own[0]))).kind, 'drawn');
  g = await state(created.id);
  assert.equal((await drawReceiver(base, zk, g, secrets[2], { address: 'c', wishes: '' })).kind, 'restarted');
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
  await submitSender(base, zk, g, secrets[0], (s) => (secrets[0] = s));

  // Same participant again with a new key: same nullifier -> rejected (client short-circuits, so go raw).
  const nullifier = await myNullifier(zk, secrets[0], g);
  await assert.rejects(
    api(base, `/api/games/${created.id}/senders`, {
      body: { round: 0, r: toHex(1n), publicKey: 'AA==', nullifier, proof: 'AA==' },
    }),
    (e: ApiRequestError) => e.status === 400 || e.status === 409,
  );

  // A non-participant (random secret) cannot produce a valid sender proof.
  const outsider = { ...secrets[1], sk: toHex(randomField()), rounds: {} };
  await assert.rejects(submitSender(base, zk, g, outsider, () => {}), /nicht registriert/);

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
  await assert.rejects(submitSender(base, zk, g, secrets[1], (s) => (secrets[1] = s)));
  globalThis.fetch = realFetch;
  const cap = captured as unknown as Record<string, unknown>;
  assert.ok(cap);
  const other = secrets[0].rounds['0'];
  const forged = { ...cap, publicKey: other.publicKey, r: toHex(await sha256ToField(base64ToBytes(other.publicKey))) };
  await assert.rejects(api(base, `/api/games/${created.id}/senders`, { body: forged }), /bereits verwendet|Ungültiger Beweis/);
  const k = await generateRsaKeys();
  const forged2 = { ...cap, publicKey: k.publicKey, r: toHex(await sha256ToField(base64ToBytes(k.publicKey))) };
  await assert.rejects(api(base, `/api/games/${created.id}/senders`, { body: forged2 }), /Ungültiger Beweis/);
  // The untouched captured request is still valid.
  await api(base, `/api/games/${created.id}/senders`, { body: cap });
});

test('invites are single use and registration closes on start', async () => {
  const created = await api<CreateGameResponse>(base, '/api/games', { body: { name: 'T', participants: ['a', 'b', 'c'] } });
  const s = newSecret(created.id, 0, 'a');
  await join(base, zk, created.id, created.invites[0].token, s);
  await assert.rejects(join(base, zk, created.id, created.invites[0].token, newSecret(created.id, 0, 'a')), /bereits verwendet/);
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
    }),
  );
});
