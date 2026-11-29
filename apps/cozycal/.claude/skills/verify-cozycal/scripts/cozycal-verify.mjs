#!/usr/bin/env node
// Launch, check and tear down an isolated Cozycal dev instance for verification.
//
//   node .claude/skills/verify-cozycal/scripts/cozycal-verify.mjs up     [--run <id>] [--port <n>]
//   node .claude/skills/verify-cozycal/scripts/cozycal-verify.mjs doctor  --run <id>
//   node .claude/skills/verify-cozycal/scripts/cozycal-verify.mjs down    --run <id>
//   node .claude/skills/verify-cozycal/scripts/cozycal-verify.mjs list
//
// Every run lives in .cloudflare/verify/<id>/: run.json, vite.log, state/ (D1, DO, R2) and
// evidence/. `down` stops the server it started and deletes state/; evidence/ is kept.

import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, webcrypto } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../../..');
const RUNS = join(REPO, '.cloudflare', 'verify');
const D1_ID = 'c6a69df7-2e34-489a-a349-1f33a0c38332';
const isWin = process.platform === 'win32';

const [command, ...rest] = process.argv.slice(2);
const flags = {};
for (let i = 0; i < rest.length; i += 2) flags[rest[i].replace(/^--/, '')] = rest[i + 1];

const paths = (run) => {
  const dir = join(RUNS, run);
  return {
    dir,
    meta: join(dir, 'run.json'),
    log: join(dir, 'vite.log'),
    state: join(dir, 'state'),
    evidence: join(dir, 'evidence'),
  };
};

const readMeta = (run) => {
  const { meta } = paths(run);
  if (!existsSync(meta)) fail(`no run "${run}" (missing ${meta})`);
  return JSON.parse(readFileSync(meta, 'utf8'));
};

function fail(message) {
  console.error(`cozycal-verify: ${message}`);
  process.exit(1);
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const freePort = () =>
  new Promise((done, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });

const portIsFree = (port) =>
  new Promise((done) => {
    const server = createServer();
    server.once('error', () => done(false));
    server.listen(port, '127.0.0.1', () => server.close(() => done(true)));
  });

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The PID listening on a TCP port, or null. */
function listenerOf(port) {
  try {
    if (isWin) {
      // IPv4 and IPv6 (Vite binds localhost, often ::1). A listener's remote address has port 0,
      // which avoids the locale-dependent state column.
      const out = execFileSync('netstat', ['-ano'], { encoding: 'utf8' });
      for (const line of out.split(/\r?\n/)) {
        const cols = line.trim().split(/\s+/);
        if (cols[0] === 'TCP' && cols[1]?.endsWith(`:${port}`) && cols[2]?.endsWith(':0')) {
          return Number(cols.at(-1));
        }
      }
      return null;
    }
    try {
      const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], {
        encoding: 'utf8',
      });
      return Number(out.trim().split('\n')[0]) || null;
    } catch (error) {
      if (error.code !== 'ENOENT') return null;
    }
    // Minimal Linux installs ship ss but not lsof.
    const out = execFileSync('ss', ['-ltnpH', `sport = :${port}`], { encoding: 'utf8' });
    return Number(out.match(/pid=(\d+)/)?.[1]) || null;
  } catch {
    return null;
  }
}

async function get(url, init) {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
    return { status: response.status, text: await response.text() };
  } catch (error) {
    return { status: 0, text: String(error) };
  }
}

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');

async function vapidKeys() {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const publicKey = b64url(await webcrypto.subtle.exportKey('raw', pair.publicKey));
  const { d } = await webcrypto.subtle.exportKey('jwk', pair.privateKey);
  return { publicKey, privateKey: d };
}

const pad = (n) => String(n).padStart(2, '0');

const localDate = () => {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

/** Read-only checks. Returns a list of [ok, label, detail]. */
async function checks(meta) {
  const base = `http://localhost:${meta.port}`;
  const results = [];
  const add = (ok, label, detail = '') => results.push([ok, label, detail]);

  add(alive(meta.pid), 'server process alive', `pid ${meta.pid}`);
  const owner = listenerOf(meta.port);
  add(owner === meta.pid, `port ${meta.port} owned by this run`, `listener pid ${owner ?? 'none'}`);

  const health = await get(`${base}/api/health`);
  add(health.status === 200 && health.text.includes('"ok":true'), 'GET /api/health', health.text);

  const page = await get(`${base}/day/${localDate()}`);
  add(
    page.status === 200 && page.text.includes('<title>Cozycal</title>'),
    'app shell served',
    `${page.status}`,
  );

  const main = await get(`${base}/src/app/main.tsx`);
  add(main.status === 200, 'app module compiles', `/src/app/main.tsx -> ${main.status}`);

  const tables = await get(`${base}/cdn-cgi/local/explorer/api/d1/database/${D1_ID}/raw`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sql: "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
    }),
  });
  const migrated = ['users', 'credentials', 'auth_sessions', 'challenges', 'feeds'].every((t) =>
    tables.text.includes(`"${t}"`),
  );
  add(migrated, 'D1 migrations applied', migrated ? '' : tables.text.slice(0, 300));

  let head = '';
  try {
    head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: REPO,
      encoding: 'utf8',
    }).trim();
  } catch {}
  add(true, 'build', `started at ${meta.commit}, HEAD now ${head} (Vite serves the working tree)`);
  return results;
}

async function up() {
  const run = flags.run ?? `run-${Date.now().toString(36)}`;
  const p = paths(run);
  if (existsSync(p.meta)) fail(`run "${run}" already exists; use doctor, or down it first`);

  const port = flags.port ? Number(flags.port) : await freePort();
  if (!(await portIsFree(port)) || listenerOf(port))
    fail(`port ${port} is in use; pick another or omit --port`);

  mkdirSync(p.state, { recursive: true });
  mkdirSync(p.evidence, { recursive: true });

  // Same migrations the deploy uses, applied to this run's empty state directory.
  const cf = join(REPO, 'node_modules', 'cf', 'bin', 'cf');
  execFileSync(
    process.execPath,
    [
      cf,
      'd1',
      'migrations',
      'apply',
      D1_ID,
      '--dir',
      'migrations/d1',
      '--local',
      '--persist-to',
      p.state,
    ],
    { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1' } },
  );

  const setupCode = randomBytes(6).toString('hex');
  const vapid = await vapidKeys();
  const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
    cwd: REPO,
    encoding: 'utf8',
  }).trim();

  const logFd = openSync(p.log, 'a');
  const vite = join(REPO, 'node_modules', 'vite', 'bin', 'vite.js');
  const child = spawn(
    process.execPath,
    [vite, '--config', join(HERE, 'verify.vite.config.ts'), '--port', String(port), '--strictPort'],
    {
      cwd: REPO,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd],
      env: {
        ...process.env,
        COZYCAL_VERIFY_STATE: p.state,
        SETUP_CODE: setupCode,
        VAPID_PUBLIC_KEY: vapid.publicKey,
        VAPID_PRIVATE_KEY: vapid.privateKey,
      },
    },
  );
  child.unref();
  closeSync(logFd);

  const meta = {
    run,
    pid: child.pid,
    port,
    url: `http://localhost:${port}`,
    setupCode,
    commit,
    startedAt: new Date().toISOString(),
    dir: relative(REPO, p.dir),
  };
  writeFileSync(p.meta, JSON.stringify(meta, null, 2));

  // Ready means usable: the Worker answers, the app compiles and D1 has its tables.
  const deadline = Date.now() + 120_000;
  let results = [];
  while (Date.now() < deadline) {
    if (!alive(child.pid)) break;
    // oxlint-disable-next-line no-await-in-loop -- polling: each attempt must wait for the previous one
    results = await checks(meta);
    if (results.every(([ok]) => ok)) {
      console.log(
        JSON.stringify({ ready: true, ...meta, evidence: relative(REPO, p.evidence) }, null, 2),
      );
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- polling: each attempt must wait for the previous one
    await sleep(1500);
  }
  for (const [ok, label, detail] of results)
    console.error(`${ok ? 'ok  ' : 'FAIL'} ${label} ${detail}`);
  console.error(readFileSync(p.log, 'utf8').split('\n').slice(-30).join('\n'));
  fail(`run "${run}" did not become ready; run \`down --run ${run}\` to clean up`);
}

async function doctor() {
  if (!flags.run) fail('doctor needs --run <id>');
  const meta = readMeta(flags.run);
  const results = await checks(meta);
  for (const [ok, label, detail] of results)
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  console.log(`url ${meta.url}  setup code ${meta.setupCode}  evidence ${meta.dir}/evidence`);
  if (!results.every(([ok]) => ok)) process.exit(1);
}

async function down() {
  if (!flags.run) fail('down needs --run <id>');
  const p = paths(flags.run);
  const meta = readMeta(flags.run);

  // Kill only the process tree this run started, never by name.
  if (alive(meta.pid)) {
    try {
      if (isWin)
        execFileSync('taskkill', ['/PID', String(meta.pid), '/T', '/F'], { stdio: 'ignore' });
      else process.kill(-meta.pid, 'SIGTERM');
    } catch {}
  }
  for (let i = 0; i < 20 && (alive(meta.pid) || listenerOf(meta.port) === meta.pid); i++) {
    // oxlint-disable-next-line no-await-in-loop -- polling: each attempt must wait for the previous one
    await sleep(250);
  }
  if (alive(meta.pid)) fail(`pid ${meta.pid} is still alive`);

  // workerd can hold its SQLite files for a moment after the tree dies.
  for (let i = 0; i < 20; i++) {
    try {
      rmSync(p.state, { recursive: true, force: true });
      break;
    } catch {
      // oxlint-disable-next-line no-await-in-loop -- polling: each attempt must wait for the previous one
      await sleep(500);
    }
  }
  if (existsSync(p.state)) fail(`could not remove ${p.state}`);

  meta.stoppedAt = new Date().toISOString();
  writeFileSync(p.meta, JSON.stringify(meta, null, 2));
  const kept = existsSync(p.evidence) ? readdirSync(p.evidence) : [];
  console.log(
    `stopped run "${flags.run}"; evidence kept in ${relative(REPO, p.evidence)} (${kept.length} files)`,
  );
}

function list() {
  if (!existsSync(RUNS)) return console.log('no runs');
  for (const run of readdirSync(RUNS)) {
    const p = paths(run);
    if (!existsSync(p.meta)) continue;
    const meta = JSON.parse(readFileSync(p.meta, 'utf8'));
    const state = meta.stoppedAt ? 'stopped' : alive(meta.pid) ? 'running' : 'dead (run down)';
    console.log(`${run}\t${state}\t${meta.url}\tstarted ${meta.startedAt}`);
  }
}

const commands = { up, doctor, down, list };
if (!commands[command])
  fail('usage: cozycal-verify.mjs up|doctor|down|list [--run <id>] [--port <n>]');
await commands[command]();
