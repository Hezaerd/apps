/**
 * Model-checks the sync protocol (Sync.tla) with TLC, then checks that each mutant of the model,
 * a copy with one known break in it, is caught. Run it with `bun run verify:sync`.
 *
 * Needs Java 11 or later: JAVA set to the binary, `java` on the PATH, JAVA_HOME, or a JDK that
 * IntelliJ or Gradle downloaded into ~/.jdks or ~/.gradle/jdks. Downloads TLC 1.7.4 into
 * node_modules/.cache on the first run, or uses TLA2TOOLS when it points at tla2tools.jar.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const HERE = import.meta.dirname;
const TLC_URL = 'https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar';
const TLC_SHA256 = '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88';
const TLC_CACHE = join(HERE, '../../node_modules/.cache/tla2tools/tla2tools-1.7.4.jar');

interface Check {
  config: string;
  says: string;
  /** Set while the current code breaks this check: it then must fail, on this rule. */
  finding?: { rule: string; says: string };
}

/** Each config is a TLC run over the whole model. */
const CHECKS: Check[] = [
  {
    config: 'NoLostEdit.cfg',
    says: 'their newest edit is never lost, through up to two lost connections',
  },
  {
    config: 'ConvergedOnline.cfg',
    says: 'both devices end up showing their newest edits while connections stay up',
  },
  {
    config: 'ConvergedReconnect.cfg',
    says: 'both devices end up showing their newest edits, through up to two lost connections',
  },
];

interface Mutant {
  name: string;
  /** The code change this mirrors, so a reader can see what the model must catch. */
  code: string;
  config: string;
  find: string;
  replace: string;
}

/** One break each, written as a text change to Sync.tla. Each must make its check fail. */
const MUTANTS: Mutant[] = [
  {
    name: 'removed collection becomes a pending delete',
    code: 'engine.ts reconcile: drop the COLLECTIONS guard for meta keys',
    config: 'NoLostEdit.cfg',
    find: 'k \\in DOMAIN known : k \\in Keys /\\',
    replace: 'k \\in DOMAIN known :',
  },
  {
    name: 'server keeps an older row',
    code: 'notebook.ts acceptPush: drop the `stored.u > row.u` refusal',
    config: 'NoLostEdit.cfg',
    find: 'refused  == {r \\in msg.rows : store[r.k] # None /\\ store[r.k].u > r.u}',
    replace: 'refused  == {r \\in msg.rows : FALSE}',
  },
  {
    name: 'remote always wins',
    code: 'rows.ts mergeRemote: drop the keep-local branch',
    config: 'NoLostEdit.cfg',
    find: 'ELSE IF IsDirty(m, h) /\\ (IF m = None THEN 0 ELSE m.at) > ru THEN "keep-local"',
    replace: 'ELSE IF FALSE THEN "keep-local"',
  },
  {
    name: 'an edit is recorded as already sent',
    code: 'engine.ts onLocalChanges: setMeta(key, { hash, ... }) instead of known?.hash',
    config: 'NoLostEdit.cfg',
    find: '[hash |-> IF known = None THEN NoHash ELSE known.hash,',
    replace: '[hash |-> new,',
  },
  {
    name: 'no live updates to other devices',
    code: 'notebook.ts acceptPush: drop the loop over ctx.getWebSockets()',
    config: 'ConvergedOnline.cfg',
    find: 'ELSE IF caughtUp[e] /\\ n > 0 THEN Append(toDev[e], update)',
    replace: 'ELSE IF FALSE THEN Append(toDev[e], update)',
  },
  {
    name: 'live updates before the catch-up',
    code: 'notebook.ts acceptPush: drop the `state?.caughtUp` check',
    config: 'ConvergedReconnect.cfg',
    find: 'ELSE IF caughtUp[e] /\\ n > 0 THEN Append(toDev[e], update)',
    replace: 'ELSE IF conn[e] /\\ n > 0 THEN Append(toDev[e], update)',
  },
  {
    name: 'assistant write skips the live update',
    code: 'notebook.ts commit(rows, null): drop the loop over ctx.getWebSockets()',
    config: 'ConvergedOnline.cfg',
    find: 'IF caughtUp[e] THEN Append(toDev[e], update) ELSE toDev[e]]',
    replace: 'IF FALSE THEN Append(toDev[e], update) ELSE toDev[e]]',
  },
  {
    name: 'assistant write goes live before the catch-up',
    code: 'notebook.ts commit(rows, null): drop the `state?.caughtUp` check',
    config: 'ConvergedReconnect.cfg',
    find: 'IF caughtUp[e] THEN Append(toDev[e], update) ELSE toDev[e]]',
    replace: 'IF conn[e] THEN Append(toDev[e], update) ELSE toDev[e]]',
  },
];

type Outcome =
  | { kind: 'pass'; states: string }
  | { kind: 'violated'; rule: string; steps: string[]; output: string }
  | { kind: 'error'; output: string };

function run(command: string, args: string[], cwd: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, out }));
  });
}

/** The JDKs that IntelliJ (~/.jdks) and Gradle toolchains (~/.gradle/jdks) download, newest first. */
function managedJdks(): string[] {
  const exe = process.platform === 'win32' ? 'java.exe' : 'java';
  return [join(homedir(), '.jdks'), join(homedir(), '.gradle', 'jdks')].flatMap((root) =>
    existsSync(root)
      ? readdirSync(root)
          .toSorted((a, b) => b.localeCompare(a, undefined, { numeric: true }))
          .map((name) => join(root, name, 'bin', exe))
          .filter((path) => existsSync(path))
      : [],
  );
}

async function findJava(): Promise<string> {
  const candidates = process.env.JAVA
    ? [process.env.JAVA]
    : [
        'java',
        ...(process.env.JAVA_HOME ? [join(process.env.JAVA_HOME, 'bin', 'java')] : []),
        ...managedJdks(),
      ];
  for (const java of candidates) {
    try {
      // oxlint-disable-next-line no-await-in-loop
      const { code } = await run(java, ['-version'], HERE);
      if (code === 0) return java;
    } catch {
      // Not there; try the next one.
    }
  }
  throw new Error(
    'Cannot find Java 11 or later on the PATH, in JAVA_HOME, ~/.jdks or ~/.gradle/jdks. ' +
      'Install one, or set JAVA to the java binary.',
  );
}

async function findTlc(): Promise<string> {
  if (process.env.TLA2TOOLS) return process.env.TLA2TOOLS;
  if (!existsSync(TLC_CACHE)) {
    console.log(`Downloading TLC 1.7.4 to ${TLC_CACHE}`);
    const response = await fetch(TLC_URL);
    if (!response.ok) throw new Error(`TLC download failed: ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const sum = createHash('sha256').update(bytes).digest('hex');
    if (sum !== TLC_SHA256) throw new Error(`TLC download has checksum ${sum}, not ${TLC_SHA256}`);
    await mkdir(dirname(TLC_CACHE), { recursive: true });
    await writeFile(TLC_CACHE, bytes);
  }
  return TLC_CACHE;
}

async function check(
  java: string,
  jar: string,
  spec: string,
  config: string,
  label: string,
): Promise<Outcome> {
  const dir = await mkdtemp(join(tmpdir(), 'cozycal-sync-'));
  await writeFile(join(dir, 'Sync.tla'), spec);
  await copyFile(join(HERE, config), join(dir, config));
  const { out } = await run(
    java,
    [
      '-XX:+UseParallelGC',
      // TLC 1.7.4's default fingerprint set (MSBDiskFPSet) sometimes ends a finished run with
      // "Division by zero" while it estimates the collision odds. The off-heap set does not.
      '-Dtlc2.tool.fp.FPSet.impl=tlc2.tool.fp.OffHeapDiskFPSet',
      '-cp',
      jar,
      'tlc2.TLC',
      '-workers',
      'auto',
      '-metadir',
      join(dir, 'states'),
      '-config',
      config,
      'Sync.tla',
    ],
    dir,
  );
  const output = join(dir, `${label}.out`);
  await writeFile(output, out);

  const violated = /Error: Invariant (\w+) is violated/.exec(out);
  if (violated?.[1]) {
    const steps = [...out.matchAll(/^State \d+: <(\w+)/gm)].map((match) => match[1] ?? '');
    return { kind: 'violated', rule: violated[1], steps, output };
  }
  if (out.includes('Model checking completed. No error has been found.')) {
    const states = /(\d+) distinct states found, 0 states left/.exec(out)?.[1] ?? '?';
    return { kind: 'pass', states };
  }
  return { kind: 'error', output };
}

async function main(): Promise<void> {
  const java = await findJava();
  const jar = await findTlc();
  const spec = await readFile(join(HERE, 'Sync.tla'), 'utf8');
  let failed = false;
  const fail = (line: string) => {
    failed = true;
    console.log(`  FAIL  ${line}`);
  };

  console.log('Checks on the model of the current code:');
  for (const item of CHECKS) {
    // TLC uses every core, so the runs go one at a time.
    // oxlint-disable-next-line no-await-in-loop
    const outcome = await check(java, jar, spec, item.config, item.config.replace('.cfg', ''));
    const name = `${item.config}: ${item.says}`;
    if (outcome.kind === 'error') {
      fail(`${name}\n        TLC did not finish; see ${outcome.output}`);
    } else if (item.finding) {
      if (outcome.kind === 'violated' && outcome.rule === item.finding.rule) {
        console.log(`  KNOWN FINDING  ${name}`);
        console.log(`        ${item.finding.rule} breaks: ${item.finding.says}`);
        console.log(`        path: ${outcome.steps.join(' -> ')}`);
        console.log(`        trace: ${outcome.output}`);
      } else if (outcome.kind === 'violated') {
        fail(`${name}\n        breaks ${outcome.rule}, not the known ${item.finding.rule}`);
        console.log(`        trace: ${outcome.output}`);
      } else {
        fail(
          `${name}\n        the known finding no longer reproduces (${outcome.states} states). ` +
            'If a fix was intended, remove `finding` from this check in run.ts.',
        );
      }
    } else if (outcome.kind === 'violated') {
      fail(`${name}\n        ${outcome.rule} breaks. Path: ${outcome.steps.join(' -> ')}`);
      console.log(`        trace: ${outcome.output}`);
    } else {
      console.log(`  PASS  ${name} (${outcome.states} distinct states)`);
    }
  }

  console.log('\nMutants, each of which must be caught:');
  for (const mutant of MUTANTS) {
    const target = CHECKS.find((item) => item.config === mutant.config);
    const name = `${mutant.name} (${mutant.code})`;
    if (target?.finding) {
      console.log(`  SKIP  ${name}\n        ${mutant.config} already fails on the known finding`);
      continue;
    }
    if (!spec.includes(mutant.find)) {
      fail(`${name}\n        its text is no longer in Sync.tla; update the mutant in run.ts`);
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop
    const outcome = await check(
      java,
      jar,
      spec.replace(mutant.find, mutant.replace),
      mutant.config,
      'mutant',
    );
    if (outcome.kind === 'violated') {
      console.log(`  CAUGHT  ${name}: ${outcome.rule} breaks in ${outcome.steps.length} states`);
    } else if (outcome.kind === 'pass') {
      fail(`${name}\n        not caught: ${mutant.config} still passes`);
    } else {
      fail(`${name}\n        TLC did not finish; see ${outcome.output}`);
    }
  }

  console.log(failed ? '\nverify:sync FAILED' : '\nverify:sync OK');
  process.exitCode = failed ? 1 : 0;
}

await main();
