#!/usr/bin/env node
/**
 * Starts, checks, reads and stops one isolated Colibri instance for verification.
 * Run from anywhere: node .claude/skills/verify-colibri/scripts/colibri-verify.mjs <command>
 *
 *   up [--port 5190]          migrate a fresh state dir, start Vite + the Worker, seed, wait for ready
 *   doctor                    read-only: is the recorded instance alive, ours, seeded and signed in?
 *   login <laura|jules|leo>   print the preview_evaluate expression that signs the tab in as a member
 *   rows [collection] [key] [--match text]
 *                             read-only server view of live rows (as Léo), e.g. rows chores vaisselle
 *   keep <feature> <file> [name]
 *                             copy a proof file into the run's evidence/<feature>/ and print its path
 *   log [lines]               tail the dev server log
 *   down                      stop the instance this helper started and delete its state; keep evidence
 */
import { spawn, spawnSync } from 'node:child_process';
import { createECDH, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../../..');
const verifyRoot = path.join(repo, '.cloudflare', 'verify');
const currentFile = path.join(verifyRoot, 'current.json');
const MEMBERS = { laura: 'Laura', jules: 'Jules', leo: 'Moi' };

const [command, ...args] = process.argv.slice(2);
const fail = (message) => {
  console.error(`colibri-verify: ${message}`);
  process.exit(1);
};
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
const current = () => (fs.existsSync(currentFile) ? readJson(currentFile) : null);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Calls `attempt` until it returns true or `tries` run out, `ms` apart. Resolves to the last result. */
async function retry(attempt, tries, ms) {
  const result = await attempt();
  if (result || tries <= 1) return result;
  await sleep(ms);
  return retry(attempt, tries - 1, ms);
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

async function get(run, pathname, cookie) {
  try {
    const response = await fetch(new URL(pathname, run.url), {
      headers: cookie ? { Cookie: cookie } : {},
      signal: AbortSignal.timeout(5000),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  } catch (error) {
    return { status: 0, body: String(error.cause?.code ?? error.message) };
  }
}

function sh(cmd, cmdArgs, options = {}) {
  return spawnSync(cmd, cmdArgs, { cwd: repo, encoding: 'utf8', windowsHide: true, ...options });
}

function gitHead() {
  return sh('git', ['rev-parse', '--short', 'HEAD']).stdout.trim();
}

async function up() {
  const existing = current();
  if (existing && alive(existing.pid)) {
    fail(`run ${existing.runId} is still up on ${existing.url}. Run doctor, or down first.`);
  }
  const portFlag = args.indexOf('--port');
  const port = Number(portFlag >= 0 ? args[portFlag + 1] : 5190);
  const runId = new Date().toISOString().replaceAll(/[:.]/g, '-');
  const runDir = path.join(verifyRoot, runId);
  const url = `http://localhost:${port}`;
  fs.mkdirSync(path.join(runDir, 'evidence'), { recursive: true });

  const busy = await get({ url }, '/api/auth/me');
  if (busy.status !== 0) fail(`something already answers on ${url}. Pick another --port.`);

  // Secrets for this run only, read by the Worker through the wrapper config's envDir.
  const vapid = createECDH('prime256v1');
  vapid.generateKeys();
  const setupCode = `verify-${randomBytes(6).toString('hex')}`;
  const vapidPublicKey = vapid.getPublicKey().toString('base64url');
  fs.writeFileSync(
    path.join(runDir, '.dev.vars'),
    [
      `SETUP_CODE=${setupCode}`,
      `VAPID_PUBLIC_KEY=${vapidPublicKey}`,
      `VAPID_PRIVATE_KEY=${vapid.getPrivateKey().toString('base64url')}`,
      '',
    ].join('\n'),
  );

  const script = readJson(path.join(repo, 'package.json')).scripts['db:migrate:local'];
  const database = script.match(/apply (\S+)/)?.[1];
  if (!database) fail('cannot find the D1 database id in package.json db:migrate:local');
  const migrate = sh(
    process.execPath,
    [
      path.join(repo, 'node_modules/cf/bin/cf'),
      'd1',
      'migrations',
      'apply',
      database,
      '--dir',
      'migrations/d1',
      '--local',
      '--persist-to',
      path.join(runDir, 'state'),
    ],
    { env: { ...process.env, CF_SEND_TELEMETRY: 'false' } },
  );
  fs.writeFileSync(path.join(runDir, 'migrate.log'), migrate.stdout + migrate.stderr);
  if (migrate.status !== 0) fail(`D1 migrations failed, see ${path.join(runDir, 'migrate.log')}`);

  const log = fs.openSync(path.join(runDir, 'dev.log'), 'a');
  const child = spawn(
    process.execPath,
    [
      path.join(repo, 'node_modules/vite/bin/vite.js'),
      '--config',
      path.join(here, 'vite.verify.config.ts'),
      '--port',
      String(port),
      '--strictPort',
    ],
    {
      cwd: repo,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', log, log],
      env: { ...process.env, COLIBRI_VERIFY_RUN: runDir, CF_SEND_TELEMETRY: 'false' },
    },
  );
  child.unref();
  const run = {
    runId,
    runDir,
    url,
    port,
    pid: child.pid,
    head: gitHead(),
    setupCode,
    vapidPublicKey,
  };
  writeJson(path.join(runDir, 'run.json'), run);
  writeJson(currentFile, run);

  // The Worker answers /api/auth/me once Vite and workerd are up.
  const answered = await retry(
    async () => !alive(child.pid) || (await get(run, '/api/auth/me')).status === 200,
    120,
    1000,
  );
  if (!answered || !alive(child.pid)) {
    fail(`server not ready on ${url}, see ${path.join(runDir, 'dev.log')}`);
  }

  const seed = sh(process.execPath, ['scripts/seed.mts', url], {
    env: { ...process.env, SETUP_CODE: setupCode },
  });
  fs.writeFileSync(path.join(runDir, 'seed.log'), seed.stdout + seed.stderr);
  if (seed.status !== 0) fail(`seed failed, see ${path.join(runDir, 'seed.log')}`);
  run.members = {};
  for (const line of seed.stdout.split('\n')) {
    const [name, id, cookie] = line.trim().split('\t');
    if (cookie?.startsWith('colibri_session=')) run.members[name] = { id, cookie };
  }
  writeJson(path.join(runDir, 'run.json'), run);
  writeJson(currentFile, run);

  // Ready means a seeded session resolves through D1, and the run's own VAPID key proves the
  // Worker read this run's .dev.vars (envDir) rather than the checkout's.
  const leo = run.members.Léo;
  const session = await get(run, '/api/auth/me', leo?.cookie);
  if (session.body?.userId !== leo?.id)
    fail(`seeded session does not resolve: ${JSON.stringify(session)}`);
  const key = await get(run, '/api/push/key', leo.cookie);
  if (key.body?.key !== vapidPublicKey)
    fail(`Worker is not using this run's .dev.vars: ${JSON.stringify(key)}`);
  console.log(`ready ${url} run=${runId} pid=${child.pid}`);
  console.log(`evidence ${path.join(runDir, 'evidence')}`);
  console.log(seed.stdout.split('\n')[0]);
}

async function doctor() {
  const run = current();
  if (!run) fail('no recorded run. Start one with up.');
  const checks = {
    run: run.runId,
    url: run.url,
    pid: run.pid,
    processAlive: alive(run.pid),
    ourInstance:
      (await get(run, '/api/push/key', run.members?.Léo?.cookie)).body?.key === run.vapidPublicKey,
    seeded: Boolean(run.members?.Léo),
    sessionValid: run.members?.Léo
      ? (await get(run, '/api/auth/me', run.members.Léo.cookie)).body?.userId === run.members.Léo.id
      : false,
    head: gitHead(),
    startedAtHead: run.head,
    stateDir: fs.existsSync(path.join(run.runDir, 'state', 'v3')),
  };
  console.log(JSON.stringify(checks, null, 2));
  const ok = checks.processAlive && checks.ourInstance && checks.sessionValid && checks.stateDir;
  if (!ok) fail('instance is not worth driving. Run down, then up.');
  if (checks.head !== checks.startedAtHead)
    console.log('note: HEAD moved since up; Vite reloads app code.');
}

function login() {
  const run = current() ?? fail('no recorded run');
  const name = MEMBERS[args[0]] ?? fail(`member must be one of ${Object.keys(MEMBERS).join(', ')}`);
  const member = run.members?.[name] ?? fail('run is not seeded');
  // Overwrites any earlier session for localhost (cookies ignore the port), then proves who is in.
  console.log(
    `document.cookie = ${JSON.stringify(`${member.cookie}; path=/; max-age=86400`)}; ` +
      `fetch('/api/auth/me').then(r => r.json()).then(me => ({ me, expected: ${JSON.stringify(member.id)}, ok: me.userId === ${JSON.stringify(member.id)} }))`,
  );
}

async function rows() {
  const run = current() ?? fail('no recorded run');
  const matchFlag = args.indexOf('--match');
  const match = matchFlag >= 0 ? args.splice(matchFlag, 2)[1] : undefined;
  const [collection, key] = args;
  process.argv.push(run.url);
  const { socket, closeSockets } = await import(
    new URL('../../../../scripts/client.mts', import.meta.url).href
  );
  try {
    const ws = await socket({ cookieHeader: () => run.members.Léo.cookie });
    const { rows: all, cursor } = await ws.hello(0);
    const live = new Map();
    for (const row of all) live.set(`${row.c}\t${row.k}`, row);
    const picked = [...live.values()].filter(
      (row) =>
        (!collection || row.c === collection) &&
        (!key || row.k === key) &&
        (!match || JSON.stringify(row.v).includes(match)),
    );
    console.log(
      JSON.stringify({ cursor, rows: picked.map(({ c, k, v, u }) => ({ c, k, v, u })) }, null, 2),
    );
  } finally {
    closeSockets();
  }
}

function keep() {
  const run = current() ?? fail('no recorded run');
  const [feature, file, name] = args;
  if (!feature || !file) fail('usage: keep <feature> <file> [name]');
  const dir = path.join(run.runDir, 'evidence', feature);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, name ?? path.basename(file));
  fs.copyFileSync(file, target);
  console.log(target);
}

function tail() {
  const run = current() ?? fail('no recorded run');
  const lines = fs.readFileSync(path.join(run.runDir, 'dev.log'), 'utf8').split('\n');
  console.log(lines.slice(-Number(args[0] ?? 40)).join('\n'));
}

/** Deletes a file or directory and reports whether it is gone; workerd can hold files briefly. */
function remove(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {}
  return !fs.existsSync(target);
}

async function down() {
  const run = current();
  if (!run) return console.log('nothing recorded; nothing to stop');
  if (alive(run.pid)) {
    if (process.platform === 'win32') sh('taskkill', ['/PID', String(run.pid), '/T', '/F']);
    else process.kill(-run.pid, 'SIGTERM');
  }
  await retry(() => !alive(run.pid), 20, 250);
  if (alive(run.pid)) fail(`pid ${run.pid} survived; stop it by pid, never by name`);
  // workerd can hold SQLite files for a moment after the kill.
  const targets = [path.join(run.runDir, 'state'), path.join(run.runDir, '.dev.vars')];
  if (!(await retry(() => targets.map(remove).every(Boolean), 20, 500))) {
    fail(`could not remove ${targets.filter((target) => fs.existsSync(target)).join(', ')}`);
  }
  fs.rmSync(currentFile, { force: true });
  console.log(`stopped ${run.url}; evidence kept in ${path.join(run.runDir, 'evidence')}`);
}

const commands = { up, doctor, login, rows, keep, log: tail, down };
if (!commands[command]) fail(`unknown command ${command ?? '(none)'}; see the header of this file`);
await commands[command]();
