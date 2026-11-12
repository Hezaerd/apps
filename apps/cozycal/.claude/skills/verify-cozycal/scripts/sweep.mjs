#!/usr/bin/env node
// Seed long content and run the layout overflow sweep in headless Chrome, in one command.
//
//   node .claude/skills/verify-cozycal/scripts/sweep.mjs --run <id> [--widths 320,390]
//   node .claude/skills/verify-cozycal/scripts/sweep.mjs --port <n>
//
// Prints the result as JSON. With --run it also writes evidence/layout-overflow-result.json.
// Exit code 0 is clean, 1 means findings, 2 means the sweep could not run.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { launch } from './headless.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNS = join(resolve(HERE, '../../../..'), '.cloudflare', 'verify');

// Long enough to overflow a phone: a one-line title, a long name, and a word with no break.
export const SEED = {
  blockTitle: 'Révision complète du chapitre 4 sur les intégrales et les primitives',
  subject: 'Mathématiques appliquées aux sciences économiques',
  todo: "Relire toutes les fiches de vocabulaire d'anglais avant le contrôle de jeudi",
  priority: 'Anticonstitutionnellementanticonstitutionnellement',
};

const flags = {};
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 2) flags[args[i].replace(/^--/, '')] = args[i + 1];

function stop(message) {
  console.error(`sweep: ${message}`);
  process.exit(2);
}

let port = flags.port;
let evidence = null;
if (flags.run) {
  const meta = join(RUNS, flags.run, 'run.json');
  if (!existsSync(meta)) stop(`no run "${flags.run}" (missing ${meta})`);
  port = JSON.parse(readFileSync(meta, 'utf8')).port;
  evidence = join(RUNS, flags.run, 'evidence');
}
if (!port) stop('pass --run <id> or --port <n>');
const widths = flags.widths ? `[${flags.widths}]` : '';
await fetch(`http://localhost:${port}/`).catch(() => stop(`nothing answers on port ${port}`));

async function seed(page) {
  await page.tap('input[placeholder="Ajouter…"]');
  await page.type(SEED.todo);
  await page.press('Enter');
  await page.tap('input[placeholder="Priorité 1"]');
  await page.type(SEED.priority);
  await page.press('Enter');
  await page.waitFor(`document.querySelectorAll('.task-text').length === 2`);

  await page.tap('button', '+ Ajouter un créneau');
  await page.waitFor(`document.activeElement?.matches('[role=dialog] input')`);
  await page.type(SEED.blockTitle);
  await page.tap('[role=dialog] button', '+ Nouvelle matière');
  await page.tap('.subject-new input');
  await page.type(SEED.subject);
  await page.tap('[role=dialog] button', 'Ajouter la matière');
  await page.tap('[role=dialog] button', 'Créer');
  await page.waitFor(
    `!document.querySelector('[role=dialog]') && !!document.querySelector('.sched-block')`,
  );
}

// A touch page has overlay scrollbars, so each frame is as wide as the sweep says it is. With a
// mouse, a page that shows its scrollbar would be measured 15 px narrower.
const page = await launch({ width: 820, height: 1180, touch: true });
let result;
try {
  await page.goto(`http://localhost:${port}/`);
  await seed(page);
  await page.evaluate(`${readFileSync(join(HERE, 'overflow-sweep.js'), 'utf8')}\n;0`);
  await page.evaluate(`overflowSweep(${widths})`);
  await page.waitFor('window.overflowSweepResult !== null', 600000);
  result = await page.evaluate('window.overflowSweepResult');
} catch (error) {
  result = { error: String(error) };
} finally {
  await page.close();
}

const json = JSON.stringify(result, null, 2);
console.log(json);
if (evidence && !result.error) {
  mkdirSync(evidence, { recursive: true });
  writeFileSync(join(evidence, 'layout-overflow-result.json'), `${json}\n`);
}
process.exit(result.error ? 2 : result.findings.length > 0 ? 1 : 0);
