/**
 * Fills a fresh local household like the design mockup, to drive the real app by hand.
 *
 * Needs the same empty local state as `pnpm smoke`, so reset it as that script's header says.
 * Prints each member's session cookie to set in a browser at the printed address.
 */
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';

import { localDate } from '../src/shared/plan.ts';
import { addDays, assigneeOf, choresOn, occurrenceKey, weekOf } from '../src/shared/rotation.ts';
import { SUGGESTIONS } from '../src/shared/suggestions.ts';
import { base, closeSockets, signUp, socket } from './client.mts';

const ROTATIONS = {
  vaisselle: ['laura', 'jules', 'moi'],
  chat: ['jules', 'moi', 'laura'],
  table: ['moi', 'laura', 'jules'],
  poubelles: ['jules', 'moi'],
  linge: ['laura', 'moi'],
  sdb: ['moi', 'laura', 'jules'],
  aspi: ['jules', 'moi', 'laura'],
  courses: ['laura', 'moi'],
};

let pushId = 0;

async function push(member, rows) {
  pushId += 1;
  member.socket.send({ t: 'push', id: pushId, rows });
  const ack = await member.socket.next(`ack of ${rows.length} rows from ${member.name}`);
  assert.equal(ack.id, pushId);
  assert.deepEqual(ack.newer, [], `the server keeps every row ${member.name} sent`);
  assert.ok(ack.range, `${member.name}'s rows are accepted`);
}

async function main() {
  const members = {
    laura: await signUp('Laura', 'rose'),
    jules: await signUp('Jules', 'ciel'),
    leo: await signUp('Moi', 'menthe'),
  };
  await Promise.all(
    Object.values(members).map(async (member) => {
      member.socket = await socket(member.client);
    }),
  );

  // Laura can be nudged and Jules cannot. Their device's host resolves nowhere, which the dev server
  // allows, so no push leaves the machine.
  const browserKey = createECDH('prime256v1');
  browserKey.generateKeys();
  const device = await members.laura.client.http('/api/push/subscribe', 'POST', {
    subscription: {
      endpoint: 'https://push.invalid/laura',
      keys: {
        p256dh: browserKey.getPublicKey().toString('base64url'),
        auth: randomBytes(16).toString('base64url'),
      },
    },
  });
  assert.equal(device.status, 200, 'Laura has a device for notifications');

  const today = localDate(new Date());
  const monday = weekOf(today)[0];
  const start = addDays(monday, -14);
  const now = Date.now();
  const chores = Object.entries(ROTATIONS).map(([id, rotation], index) =>
    Object.assign({ id }, SUGGESTIONS[index], {
      start,
      rotation: rotation.map((name) => members[name].id),
      remind: id === 'table',
      archived: false,
    }),
  );
  await push(
    members.laura,
    chores.map((chore) => ({ c: 'chores', k: chore.id, v: chore, u: now })),
  );

  const byId = new Map(Object.values(members).map((member) => [member.id, member]));
  const empty = new Map();
  const ticks = new Map(Object.values(members).map((member) => [member, []]));
  let skipped = 0;
  for (let day = addDays(monday, -7); day <= today; day = addDays(day, 1)) {
    for (const chore of choresOn(chores, day)) {
      const key = occurrenceKey(chore.id, day);
      const forgotten = day === addDays(today, -1) && skipped++ === 0;
      if (forgotten || (day === today && chore.id !== 'vaisselle')) continue;
      const member = byId.get(assigneeOf(chore, day, empty));
      const at = new Date(`${day}T${chore.time}:00`).getTime() - 8 * 60_000;
      ticks.get(member).push({ c: 'completions', k: key, v: { key, by: member.id, at }, u: now });
    }
  }
  for (const [member, rows] of ticks) if (rows.length > 0) await push(member, rows);

  const swapped = choresOn(chores, today).find(
    (chore) => assigneeOf(chore, today, empty) === members.jules.id,
  );
  assert.ok(swapped, 'Jules has a chore today to give to Léo');
  const key = occurrenceKey(swapped.id, today);
  await push(members.leo, [
    { c: 'overrides', k: key, v: { key, assignee: members.leo.id, by: members.leo.id }, u: now },
  ]);

  console.log(
    `seed: ${chores.length} chores, swapped ${key} to Léo, a device for Laura, on ${base.origin}`,
  );
  for (const member of Object.values(members)) {
    console.log(`${member.name}\t${member.id}\t${member.client.cookieHeader()}`);
  }
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  closeSockets();
}
