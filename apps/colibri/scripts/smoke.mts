/**
 * End-to-end check of passkey accounts and household sync against a running dev server.
 *
 * The household holds three members at most, so each run needs empty local state:
 * stop `pnpm dev`, delete `.cloudflare/state`, run `pnpm db:migrate:local`, start `pnpm dev`
 * with `SETUP_CODE=smoke-setup-code` in `.dev.vars`, then run `pnpm smoke`.
 */
import assert from 'node:assert/strict';

import { browser, closeSockets, passkey, setupCode, signUp, socket } from './client.mts';

const memberRow = (member) => ({ id: member.id, name: member.name, color: member.color });

function liveValue(rows, c, k) {
  return rows.findLast((row) => row.c === c && row.k === k)?.v;
}

async function main() {
  const anonymous = browser();
  const signedOut = await anonymous.http('/api/sync');
  assert.equal(signedOut.status, 401, '/api/sync without a session is refused');
  assert.deepEqual(signedOut.body, { error: 'signed_out' });
  const pushRoutes = ['/api/nudge', '/api/push/subscribe'];
  const refused = await Promise.all(pushRoutes.map((path) => anonymous.http(path, 'POST', {})));
  assert.deepEqual(
    refused.map((response) => response.status),
    [401, 401],
    'nudges and subscriptions without a session are refused',
  );

  const wrong = await anonymous.http('/api/auth/register/options', 'POST', {
    setupCode: 'definitely-wrong',
    name: 'Intrus',
    color: 'rose',
  });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.body.error, 'wrong_code');

  const a = await signUp('Alice', 'rose');
  const b = await signUp('Bruno', 'ciel');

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
    days: [0, 1, 2, 3, 4, 5, 6],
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

  const c = await signUp('Chloé', 'menthe');
  const joined = await socketB.next('the new member on B');
  assert.deepEqual(
    joined.rows.map((row) => row.v),
    [memberRow(c)],
    'a new member reaches connected devices',
  );

  const fourth = browser();
  const full = await fourth.http('/api/auth/register/options', 'POST', {
    setupCode,
    name: 'Denis',
    color: 'lilas',
  });
  assert.equal(full.status, 403, 'a fourth member is refused');
  assert.deepEqual(full.body, { error: 'household_full' });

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
  assert.equal(caughtUp.cursor, ackSentinel.range.to + 1, 'B catches up on every accepted row');
  again.close();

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
