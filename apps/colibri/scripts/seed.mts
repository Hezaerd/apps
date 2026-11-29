/**
 * Fills a fresh local household like the design mockup, to drive the real app by hand.
 *
 * Each run starts a new household, so it can run against a dev server that already holds others.
 * Prints each member's session cookie to set in a browser at the printed address.
 */
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';

import { localDate } from '../src/shared/plan.ts';
import { addDays, choresOn, occurrenceKey, turnOf, weekOf } from '../src/shared/rotation.ts';
import { SUGGESTIONS } from '../src/shared/suggestions.ts';
import { base, closeSockets, inviteCode, signUp, socket } from './client.mts';

// The week turns start two weeks back, so this week is the third rotation entry's: Léo, Jules, Laura.
const CHORES = {
  vaisselle: {
    title: 'Vaisselle',
    emoji: '🍽️',
    schedule: { kind: 'days', days: [0, 1, 2, 3, 4, 5, 6], every: 1 },
    times: ['20:00'],
    turns: 'week',
    rotation: ['laura', 'jules', 'leo'],
  },
  poubelles: {
    title: 'Poubelles',
    emoji: '🗑️',
    schedule: { kind: 'days', days: [1, 4], every: 1 },
    times: ['20:00'],
    turns: 'week',
    rotation: ['jules', 'leo'],
  },
  linge: {
    title: 'Linge',
    emoji: '🧺',
    schedule: { kind: 'days', days: [3, 0], every: 1 },
    times: ['10:00'],
    turns: 'week',
    rotation: ['laura', 'leo'],
  },
  chat: { ...SUGGESTIONS[1], rotation: ['jules', 'leo', 'laura'] },
  table: { ...SUGGESTIONS[2], rotation: ['laura', 'jules', 'leo'] },
  sdb: { ...SUGGESTIONS[5], rotation: ['leo', 'laura', 'jules'] },
  aspi: { ...SUGGESTIONS[6], rotation: ['jules', 'leo', 'laura'] },
  courses: {
    title: 'Faire les courses',
    emoji: '🛒',
    schedule: { kind: 'days', days: [6], every: 1 },
    times: [null],
    turns: 'each',
    rotation: ['laura', 'leo'],
  },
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
  // Laura starts the household and invites the others, so Laura is its owner.
  const laura = await signUp('Laura', 'rose', {
    householdName: 'La maison',
    timeZone: 'America/Puerto_Rico',
  });
  const code = await inviteCode(laura);
  const members = {
    laura,
    jules: await signUp('Jules', 'ciel', { inviteCode: code }),
    leo: await signUp('Léo', 'menthe', { inviteCode: code }),
  };
  await Promise.all(
    Object.values(members).map(async (member) => {
      member.socket = await socket(member.client);
    }),
  );

  // Laura can be nudged and Jules cannot. Laura's device host resolves nowhere, which the dev server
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
  const chores = Object.entries(CHORES).map(([id, chore]) =>
    Object.assign({ turns: 'each' }, chore, {
      id,
      start,
      rotation: chore.rotation.map((name) => members[name].id),
      remind: id === 'table',
      archived: false,
    }),
  );
  await push(
    members.laura,
    chores.map((chore) => ({ c: 'chores', k: chore.id, v: chore, u: now })),
  );

  const byId = new Map(Object.values(members).map((member) => [member.id, member]));
  const ticks = new Map(Object.values(members).map((member) => [member, []]));
  let skipped = 0;
  for (let day = addDays(monday, -7); day <= today; day = addDays(day, 1)) {
    for (const chore of choresOn(chores, day)) {
      for (const [slot, time] of chore.times.entries()) {
        const key = occurrenceKey(chore.id, day, slot);
        const forgotten = day === addDays(today, -1) && skipped++ === 0;
        if (forgotten || (day === today && chore.id !== 'chat')) continue;
        const member = byId.get(turnOf(chore, day, slot));
        const at = new Date(`${day}T${time ?? '12:00'}:00`).getTime() - 8 * 60_000;
        ticks.get(member).push({ c: 'completions', k: key, v: { key, by: member.id, at }, u: now });
      }
    }
  }
  for (const [member, rows] of ticks) if (rows.length > 0) await push(member, rows);

  // Tomorrow's Vaisselle goes to Laura, so Léo's week shows one day in Laura's colour.
  const key = occurrenceKey('vaisselle', addDays(today, 1));
  await push(members.leo, [
    { c: 'overrides', k: key, v: { key, assignee: members.laura.id, by: members.leo.id }, u: now },
  ]);

  console.log(
    `seed: ${chores.length} chores, swapped ${key} to Laura, a device for Laura, on ${base.origin}`,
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
