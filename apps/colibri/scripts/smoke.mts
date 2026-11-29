/**
 * End-to-end check of passkey accounts, households and sync against a running dev server.
 *
 * Every run starts its own households, so it needs no reset: start `bun dev` (or the
 * verify-colibri instance) and run `bun run smoke [url]`.
 */
import assert from 'node:assert/strict';

import { browser, closeSockets, inviteCode, passkey, signUp, socket } from './client.mts';

const memberRow = (member) => ({ id: member.id, name: member.name, color: member.color });

function liveValue(rows, c, k) {
  return rows.findLast((row) => row.c === c && row.k === k)?.v;
}

async function main() {
  const anonymous = browser();
  const signedOut = await anonymous.http('/api/sync');
  assert.equal(signedOut.status, 401, '/api/sync without a session is refused');
  assert.deepEqual(signedOut.body, { error: 'signed_out' });
  const privateRoutes = ['/api/nudge', '/api/push/subscribe', '/api/household/invite'];
  const refused = await Promise.all(privateRoutes.map((path) => anonymous.http(path, 'POST', {})));
  assert.deepEqual(
    refused.map((response) => response.status),
    [401, 401, 401],
    'nudges, subscriptions and invitations without a session are refused',
  );
  assert.equal((await anonymous.http('/api/household')).status, 401);

  const noZone = await anonymous.http('/api/auth/register/options', 'POST', {
    householdName: 'Sans fuseau',
    timeZone: 'Mars/Olympus',
    name: 'Intrus',
    color: 'rose',
  });
  assert.equal(noZone.status, 400, 'a household needs a real time zone');

  const wrong = await anonymous.http('/api/auth/register/options', 'POST', {
    inviteCode: 'AAAA-AAAA',
    name: 'Intrus',
    color: 'rose',
  });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.body.error, 'wrong_code');

  const a = await signUp('Alice', 'rose', { householdName: 'Smoke A', timeZone: 'Europe/Paris' });
  const code = await inviteCode(a);
  const b = await signUp('Bruno', 'ciel', { inviteCode: code.toLowerCase().replace('-', ' ') });
  assert.equal(await inviteCode(b), code, 'every member shares the same invitation');
  const info = await b.client.http('/api/household');
  assert.deepEqual(info.body, {
    name: 'Smoke A',
    ownerId: a.id,
    timeZone: 'Europe/Paris',
    invite: { code, expiresAt: info.body.invite.expiresAt },
  });

  const socketA = await socket(a.client, { 'X-Colibri-Member': b.id });
  const socketB = await socket(b.client);
  const helloA = await socketA.hello(0);
  const helloB = await socketB.hello(0);
  for (const hello of [helloA, helloB]) {
    assert.deepEqual(liveValue(hello.rows, 'members', a.id), memberRow(a), 'A is a member');
    assert.deepEqual(liveValue(hello.rows, 'members', b.id), memberRow(b), 'B is a member');
  }

  const doneKey = 'vaisselle:2030-01-15';
  const done = { c: 'completions', k: doneKey, v: { key: doneKey, by: a.id, at: 2000 }, u: 2000 };
  socketA.send({ t: 'push', id: 1, rows: [done] });
  const ackDone = await socketA.next('ack of the completion');
  assert.equal(ackDone.t, 'ack');
  assert.equal(ackDone.id, 1);
  assert.ok(ackDone.range, "the completion is accepted, B's member header from A ignored");
  assert.equal(ackDone.range.to - ackDone.range.from, 0);
  assert.deepEqual(ackDone.newer, []);
  const liveDone = await socketB.next('the completion on B');
  assert.equal(liveDone.t, 'rows');
  assert.deepEqual(
    liveDone.rows.map(({ c, k, v, u }) => ({ c, k, v, u })),
    [done],
    'B receives the completion as A sent it',
  );
  assert.equal(liveDone.rows[0].s, ackDone.range.from);

  const forgedKey = 'linge:2030-01-15';
  const forged = {
    c: 'completions',
    k: forgedKey,
    v: { key: forgedKey, by: b.id, at: 3000 },
    u: 3000,
  };
  const rename = { c: 'members', k: a.id, v: { ...memberRow(a), name: 'Reine' }, u: 9e12 };
  socketA.send({ t: 'push', id: 2, rows: [forged, rename] });
  const ackForged = await socketA.next('ack of the forged rows');
  assert.equal(ackForged.id, 2);
  assert.equal(ackForged.range, null, 'nothing is accepted');
  assert.deepEqual(ackForged.newer[0], { c: 'completions', k: forgedKey, v: null, u: 3000, s: 0 });
  assert.equal(ackForged.newer[1].c, 'members');
  assert.deepEqual(ackForged.newer[1].v, memberRow(a), 'the stored member comes back');
  assert.equal(ackForged.newer[1].u, 9e12);

  const chore = {
    id: 'vaisselle',
    title: 'Vaisselle',
    times: [null],
    emoji: '🍽️',
    schedule: { kind: 'days', days: [0, 1, 2, 3, 4, 5, 6], every: 1 },
    start: '2030-01-01',
    rotation: [a.id, b.id],
    remind: false,
    archived: false,
  };
  const sentinel = { c: 'chores', k: chore.id, v: chore, u: 4000 };
  socketA.send({ t: 'push', id: 3, rows: [sentinel] });
  const ackSentinel = await socketA.next('ack of the chore');
  assert.equal(ackSentinel.id, 3);
  assert.ok(ackSentinel.range);
  const afterForged = await socketB.next('the next update on B');
  assert.deepEqual(
    afterForged.rows.map(({ c, k }) => ({ c, k })),
    [{ c: 'chores', k: 'vaisselle' }],
    'B receives nothing from the forged push',
  );

  const c = await signUp('Chloé', 'menthe', { inviteCode: code });
  const joined = await socketB.next('the new member on B');
  assert.deepEqual(
    joined.rows.map((row) => row.v),
    [memberRow(c)],
    'a new member reaches connected devices',
  );

  await Promise.all(
    [
      ['Denis', 'lilas'],
      ['Emma', 'beurre'],
      ['Farid', 'peche'],
    ].map(([name, color]) => signUp(name, color, { inviteCode: code })),
  );
  const seventh = await browser().http('/api/auth/register/options', 'POST', {
    inviteCode: code,
    name: 'Gaspard',
    color: 'rose',
  });
  assert.equal(seventh.status, 403, 'a seventh member is refused');
  assert.deepEqual(seventh.body, { error: 'household_full' });
  assert.deepEqual((await a.client.http('/api/household/invite', 'POST', {})).body, {
    error: 'household_full',
  });

  const phone = browser();
  const recover = await phone.http('/api/auth/register/options', 'POST', {
    recoveryCode: a.recoveryCode.toLowerCase(),
  });
  assert.equal(recover.status, 200, 'recovery still works in a full household');
  assert.equal(recover.body.user.name, 'Alice');
  const recovered = await phone.http('/api/auth/register/verify', 'POST', {
    response: passkey().register(recover.body),
  });
  assert.equal(recovered.status, 200);
  assert.notEqual(recovered.body.recoveryCode, a.recoveryCode, 'a recovery code works once');
  assert.equal((await phone.http('/api/auth/me')).body.userId, a.id);

  const tablet = browser();
  const login = await tablet.http('/api/auth/login/options', 'POST', {});
  const loggedIn = await tablet.http('/api/auth/login/verify', 'POST', {
    response: b.key.assert(login.body),
  });
  assert.equal(loggedIn.status, 200, 'B signs in with the passkey');
  assert.equal((await tablet.http('/api/auth/me')).body.userId, b.id);

  socketA.close();
  socketB.close();
  const again = await socket(tablet);
  const caughtUp = await again.hello(0);
  assert.deepEqual(liveValue(caughtUp.rows, 'completions', doneKey), done.v);
  assert.deepEqual(liveValue(caughtUp.rows, 'chores', chore.id), { ...chore, turns: 'each' });
  for (const member of [a, b, c]) {
    assert.deepEqual(liveValue(caughtUp.rows, 'members', member.id), memberRow(member));
  }
  assert.equal(
    liveValue(caughtUp.rows, 'completions', forgedKey),
    undefined,
    'refused rows stay out',
  );
  // After the chore came the four members who joined: Chloé, Denis, Emma and Farid.
  assert.equal(caughtUp.cursor, ackSentinel.range.to + 4, 'B catches up on every accepted row');
  again.close();

  // A second household sees nothing of the first, and cannot act on it.
  const z = await signUp('Zoé', 'lilas', {
    householdName: 'Smoke B',
    timeZone: 'Pacific/Auckland',
  });
  const zoneZ = (await z.client.http('/api/household')).body.timeZone;
  assert.equal(zoneZ, 'Pacific/Auckland', 'each household keeps the zone it was made in');
  assert.notEqual(await inviteCode(z), code);
  const socketZ = await socket(z.client);
  const helloZ = await socketZ.hello(0);
  assert.deepEqual(
    helloZ.rows.map((row) => ({ c: row.c, k: row.k })),
    [{ c: 'members', k: z.id }],
    'a new household starts with only its own member',
  );
  const nudgeZ = await z.client.http('/api/nudge', 'POST', { key: doneKey });
  assert.equal(nudgeZ.status, 409, "another household's chore cannot be nudged");
  assert.equal(nudgeZ.body.error, 'unknown_occurrence');
  const choreZ = { ...chore, rotation: [z.id] };
  socketZ.send({ t: 'push', id: 1, rows: [{ c: 'chores', k: chore.id, v: choreZ, u: 9000 }] });
  assert.ok((await socketZ.next('ack of the chore of Z')).range, 'the same chore id is its own');

  // Only the owner revokes, renames and removes, and only within their household.
  const socketC = await socket(c.client);
  await socketC.hello(0);
  const watcher = await socket(b.client);
  await watcher.hello(0);
  const notOwner = await b.client.http('/api/household/remove', 'POST', { memberId: c.id });
  assert.deepEqual(notOwner.body, { error: 'owner_only' });
  assert.equal((await b.client.http('/api/household/invite/revoke', 'POST', {})).status, 403);
  const self = await a.client.http('/api/household/remove', 'POST', { memberId: a.id });
  assert.deepEqual(self.body, { error: 'owner_stays' });
  const stranger = await a.client.http('/api/household/remove', 'POST', { memberId: z.id });
  assert.deepEqual(stranger.body, { error: 'unknown_member' });
  const renamed = await a.client.http('/api/household/rename', 'POST', { name: 'Chez nous' });
  assert.deepEqual(renamed.body, { name: 'Chez nous' });

  const removed = await a.client.http('/api/household/remove', 'POST', { memberId: c.id });
  assert.deepEqual(removed.body, { ok: true });
  const gone = await watcher.next('the removal on B');
  assert.deepEqual(
    gone.rows.map((row) => ({ c: row.c, k: row.k, v: row.v })),
    [{ c: 'members', k: c.id, v: null }],
    'the removed member leaves every device',
  );
  assert.equal((await c.client.http('/api/auth/me')).body.userId, null, 'their session ends');
  assert.equal((await c.client.http('/api/sync')).status, 401);
  const stray = browser();
  const relogin = await stray.http('/api/auth/login/options', 'POST', {});
  const refusedKey = await stray.http('/api/auth/login/verify', 'POST', {
    response: c.key.assert(relogin.body),
  });
  assert.deepEqual(refusedKey.body, { error: 'unknown_passkey' }, 'their passkey opens nothing');

  const revoked = await a.client.http('/api/household/invite/revoke', 'POST', {});
  assert.deepEqual(revoked.body, { ok: true });
  const late = await browser().http('/api/auth/register/options', 'POST', {
    inviteCode: code,
    name: 'Hugo',
    color: 'ciel',
  });
  assert.deepEqual(late.body, { error: 'wrong_code' }, 'a revoked invitation opens nothing');
  for (const open of [socketZ, socketC, watcher]) open.close();

  console.log('smoke: passed');
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  closeSockets();
}
