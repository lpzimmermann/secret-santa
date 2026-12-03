import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/server/app.ts';
import { openDb } from '../src/server/db.ts';
import { assignmentExists, drawAssignment, isValidAssignment, type ExclusionPair } from '../src/shared/draw.ts';
import type { AdminView, CreateGameResponse, MeView } from '../src/shared/api.ts';

test('draws are always valid and respect exclusions', () => {
  const pairs: ExclusionPair[] = [[0, 1], [2, 3]];
  for (let i = 0; i < 2000; i++) {
    const a = drawAssignment(6, pairs)!;
    assert.ok(isValidAssignment(a, pairs), String(a));
    assert.notEqual(a[0], 1);
    assert.notEqual(a[1], 0);
  }
});

test('draws are roughly uniform over all valid assignments', () => {
  // 4 people, Anna(0)&Ben(1) excluded: valid assignments are the derangements avoiding 0<->1.
  const pairs: ExclusionPair[] = [[0, 1]];
  const counts = new Map<string, number>();
  const runs = 20000;
  for (let i = 0; i < runs; i++) {
    const k = drawAssignment(4, pairs)!.join('');
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const expected = runs / counts.size;
  for (const c of counts.values()) assert.ok(Math.abs(c - expected) < expected * 0.15, `${c} vs ${expected}`);
});

test('impossible exclusions are detected; tight ones still work', () => {
  // 3 people with one couple: both partners could only give to the third person.
  assert.equal(assignmentExists(3, [[0, 1]]), false);
  assert.equal(assignmentExists(4, [[0, 1]]), true);
  assert.equal(drawAssignment(3, [[0, 1], [1, 2]]), null);
  // Two couples in 4 people: only the cross assignments remain.
  const a = drawAssignment(4, [[0, 1], [2, 3]])!;
  assert.ok(isValidAssignment(a, [[0, 1], [2, 3]]));
  // Large group with many couples.
  const n = 40;
  const couples: ExclusionPair[] = Array.from({ length: n / 2 }, (_, i) => [2 * i, 2 * i + 1]);
  assert.ok(isValidAssignment(drawAssignment(n, couples)!, couples));
});

async function setup() {
  const app = await buildApp({ db: openDb(':memory:') });
  const post = (url: string, body: unknown, headers = {}) => app.inject({ method: 'POST', url, payload: body as object, headers });
  const get = (url: string, headers = {}) => app.inject({ method: 'GET', url, headers });
  return { app, post, get };
}

test('full flow: create, every link reveals a valid receiver, organiser sees only status', async () => {
  const { post, get } = await setup();
  const names = ['Anna', 'Ben', 'Clara', 'David', 'Eva'];
  const res = await post('/api/games', { name: 'Test', participants: names, exclusions: [['Anna', 'Ben']], note: '15. Dezember' });
  assert.equal(res.statusCode, 200, res.body);
  const { id, adminToken } = res.json<CreateGameResponse>();

  assert.equal((await get(`/api/games/${id}/admin`)).statusCode, 403);
  const admin = (await get(`/api/games/${id}/admin`, { 'x-admin-token': adminToken })).json<AdminView>();
  assert.equal(admin.people.length, 5);
  assert.deepEqual(admin.exclusions, [['Anna', 'Ben']]);
  assert.ok(!JSON.stringify(admin).includes('receiver'));

  const receivers = new Map<string, string>();
  for (const p of admin.people) {
    const before = (await get(`/api/games/${id}/me`, { 'x-token': p.token })).json<MeView>();
    assert.equal(before.you, p.name);
    assert.equal(before.receiver, undefined);
    const after = (await post(`/api/games/${id}/reveal`, {}, { 'x-token': p.token })).json<MeView>();
    assert.ok(after.receiver);
    receivers.set(p.name, after.receiver!);
    // Reopening the link shows the same result.
    assert.equal((await get(`/api/games/${id}/me`, { 'x-token': p.token })).json<MeView>().receiver, after.receiver);
  }
  assert.deepEqual([...receivers.values()].sort(), [...names].sort());
  for (const [g, r] of receivers) assert.notEqual(g, r);
  assert.notEqual(receivers.get('Anna'), 'Ben');
  assert.notEqual(receivers.get('Ben'), 'Anna');

  const after = (await get(`/api/games/${id}/admin`, { 'x-admin-token': adminToken })).json<AdminView>();
  assert.ok(after.people.every((p) => p.seen));
});

test('rejects bad input and bad links', async () => {
  const { post, get } = await setup();
  const bad = async (body: unknown, msg: RegExp) => {
    const r = await post('/api/games', body);
    assert.equal(r.statusCode, 400);
    assert.match(r.json().error, msg);
  };
  await bad({ name: 'x', participants: ['A', 'B'] }, /Mindestens/);
  await bad({ name: 'x', participants: ['A', 'B', 'a'] }, /eindeutig/);
  await bad({ name: 'x', participants: ['A', 'B', 'C'], exclusions: [['A', 'Z']] }, /Teilnehmerliste/);
  await bad({ name: 'x', participants: ['A', 'B', 'C'], exclusions: [['A', 'B'], ['B', 'C']] }, /geht die Auslosung nicht auf/);

  const { id } = (await post('/api/games', { name: 'x', participants: ['A', 'B', 'C'] })).json<CreateGameResponse>();
  assert.equal((await get(`/api/games/${id}/me`, { 'x-token': 'nope' })).statusCode, 403);
  assert.equal((await get(`/api/games/${id}/me`)).statusCode, 403);
  assert.equal((await get(`/api/games/doesnotexist/me`, { 'x-token': 'x' })).statusCode, 404);
});
