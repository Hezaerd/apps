/**
 * Model-checks the sync protocol in `verification/sync/Sync.tla` with TLC.
 *
 * Runs every check in `verification/sync/checks.json` and compares each result with what the
 * check expects: a pass, or one named rule broken. A mutant check copies the spec, applies its
 * edits, and must break its rule, which shows the rule can fail.
 *
 *   bun run verify:sync                 every check
 *   bun run verify:sync main            only the checks named
 *   bun run verify:sync main --trace    also print TLC's full output
 *   bun run verify:sync --explain FILE  print a saved TLC trace as steps
 *
 * Java 11 or later comes from `JAVA`, else `java` on PATH, else a pinned Temurin JRE that is
 * downloaded once. `tla2tools.jar` comes from `TLA2TOOLS`, else a pinned download. Downloads are
 * checked against a SHA-256 and kept in `node_modules/.cache/colibri-tla`. The JRE's SHA-256 is
 * the one Adoptium publishes. The TLA+ release publishes none for 1.7.4, so the jar's is the hash
 * of the GitHub release asset as first downloaded (2026-11-17).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { cpSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SPEC_DIR = path.join(ROOT, 'verification', 'sync');
const CACHE = path.join(ROOT, 'node_modules', '.cache', 'colibri-tla');

const TLA = {
  url: 'https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar',
  sha256: '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88',
};
const JRE_RELEASE = 'jdk-21.0.9+10';
/** A check that runs longer has a model that grew too big, or a mutant that never settles. */
const TIME_LIMIT_MS = 5 * 60_000;

interface Check {
  name: string;
  config: string;
  /** What TLC must report: "pass", or the name of the one rule it must find broken. */
  expect: string;
  why: string;
  /** For a mutant: the code it breaks, and the matching edits to the spec. */
  code?: string;
  edits?: { find: string; replace: string }[];
}

function sha256(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

async function download(url: string, file: string, expected: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`download failed: ${response.status} ${url}`);
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  const actual = sha256(file);
  if (actual !== expected) {
    rmSync(file);
    throw new Error(`checksum mismatch for ${url}: expected ${expected}, got ${actual}`);
  }
}

async function tlaJar(): Promise<string> {
  if (process.env.TLA2TOOLS) return process.env.TLA2TOOLS;
  const jar = path.join(CACHE, 'tla2tools-1.7.4.jar');
  if (existsSync(jar) && sha256(jar) === TLA.sha256) return jar;
  console.log('Downloading tla2tools.jar 1.7.4');
  await download(TLA.url, jar, TLA.sha256);
  return jar;
}

function javaMajor(binary: string): number | null {
  const run = spawnSync(binary, ['-version'], { encoding: 'utf8' });
  const match = /version "(\d+)(?:\.(\d+))?/.exec(`${run.stderr}${run.stdout}`);
  if (run.status !== 0 || !match) return null;
  return match[1] === '1' ? Number(match[2]) : Number(match[1]);
}

function findJava(dir: string): string | null {
  const exe = process.platform === 'win32' ? 'java.exe' : 'java';
  for (const entry of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    if (path.basename(entry) === exe && path.basename(path.dirname(entry)) === 'bin') {
      return path.join(dir, entry);
    }
  }
  return null;
}

async function findJavaBinary(): Promise<string> {
  if (process.env.JAVA) return process.env.JAVA;
  if ((javaMajor('java') ?? 0) >= 11) return 'java';

  const dir = path.join(CACHE, JRE_RELEASE.replace('+', '_'));
  const cached = existsSync(dir) ? findJava(dir) : null;
  if (cached) return cached;

  const os = { win32: 'windows', darwin: 'mac', linux: 'linux' }[process.platform as string];
  const arch = { x64: 'x64', arm64: 'aarch64' }[process.arch as string];
  if (!os || !arch) throw new Error('No Java 11+ found. Install one, or set JAVA to its binary.');
  const api = `https://api.adoptium.net/v3/assets/release_name/eclipse/${encodeURIComponent(JRE_RELEASE)}?architecture=${arch}&image_type=jre&os=${os}`;
  const release = (await (await fetch(api)).json()) as {
    binaries: { package: { link: string; checksum: string; name: string } }[];
  };
  const pkg = release.binaries[0]?.package;
  if (!pkg) throw new Error(`No Temurin ${JRE_RELEASE} JRE for ${os}/${arch}. Set JAVA.`);
  console.log(`Downloading Temurin ${JRE_RELEASE} JRE`);
  mkdirSync(dir, { recursive: true });
  const archive = path.join(CACHE, pkg.name);
  await download(pkg.link, archive, pkg.checksum);
  // Windows ships bsdtar, which also reads zip; a GNU tar earlier on PATH would not.
  const tar =
    process.platform === 'win32'
      ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
      : 'tar';
  execFileSync(tar, ['-xf', archive], { cwd: dir });
  rmSync(archive);
  const found = findJava(dir);
  if (!found) throw new Error(`No java binary inside ${pkg.name}`);
  return found;
}

/** Copies the spec and applies a mutant's edits. Each edit must match exactly once. */
function mutate(check: Check): string {
  const dir = mkdtempSync(path.join(tmpdir(), `colibri-tla-${check.name}-`));
  cpSync(SPEC_DIR, dir, { recursive: true });
  const file = path.join(dir, 'Sync.tla');
  let text = readFileSync(file, 'utf8');
  for (const { find, replace } of check.edits ?? []) {
    const count = text.split(find).length - 1;
    if (count !== 1) {
      throw new Error(`${check.name}: edit text found ${count} times in Sync.tla: ${find}`);
    }
    text = text.replace(find, () => replace);
  }
  writeFileSync(file, text);
  return dir;
}

interface Outcome {
  result: string;
  states: string;
  seconds: number;
  output: string;
}

function runTlc(javaBin: string, jar: string, check: Check): Outcome {
  const dir = check.edits ? mutate(check) : SPEC_DIR;
  const meta = mkdtempSync(path.join(tmpdir(), 'colibri-tlc-'));
  const started = Date.now();
  const run = spawnSync(
    javaBin,
    [
      '-XX:+UseParallelGC',
      '-cp',
      jar,
      'tlc2.TLC',
      '-deadlock',
      '-workers',
      'auto',
      '-metadir',
      meta,
      '-config',
      check.config,
      'Sync.tla',
    ],
    { cwd: dir, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: TIME_LIMIT_MS },
  );
  rmSync(meta, { recursive: true, force: true });
  if (dir !== SPEC_DIR) rmSync(dir, { recursive: true, force: true });
  const output = `${run.stdout}${run.stderr}`;
  const broken = /Error: Invariant (\w+) is violated/.exec(output);
  // The last count is the total. TLC may group digits with a locale separator.
  const counts = [...output.matchAll(/(\d[\d,.\s?]*) distinct states found/g)];
  const states = counts.at(-1)?.[1]?.replaceAll(/\D/g, '') ?? '?';
  let result = run.error ? 'timeout' : 'error';
  if (broken) result = broken[1]!;
  else if (output.includes('Model checking completed. No error has been found.')) result = 'pass';
  return { result, states, seconds: (Date.now() - started) / 1000, output };
}

/** TLC's error trace, one line per step: the action, then only the variables it changed. */
function steps(output: string): string {
  const parts = output.replaceAll('\r', '').split(/\nState (\d+): <(\w+)[^\n]*>\n/);
  const lines: string[] = [];
  let previous = new Map<string, string>();
  for (let index = 1; index + 2 < parts.length; index += 3) {
    const body = parts[index + 2]!.split('\n\n')[0]!;
    const current = new Map<string, string>();
    for (const block of body.split(/\n(?=\/\\ )/)) {
      const match = /^\/\\ (\w+) = ([\s\S]*)$/.exec(block.trim());
      if (match) current.set(match[1]!, match[2]!.replaceAll(/\s+/g, ' '));
    }
    lines.push(`${parts[index]}. ${parts[index + 1]}`);
    for (const [name, value] of current) {
      if (previous.get(name) !== value) lines.push(`     ${name} = ${value}`);
    }
    previous = current;
  }
  return lines.join('\n');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const explain = args.indexOf('--explain');
  if (explain !== -1) {
    console.log(steps(readFileSync(args[explain + 1]!, 'utf8')));
    return;
  }
  const trace = args.includes('--trace');
  const names = args.filter((arg) => !arg.startsWith('--'));
  const checks = (
    JSON.parse(readFileSync(path.join(SPEC_DIR, 'checks.json'), 'utf8')) as Check[]
  ).filter((check) => names.length === 0 || names.includes(check.name));
  if (checks.length === 0) throw new Error(`No check named ${names.join(', ')}`);

  mkdirSync(CACHE, { recursive: true });
  const [javaBin, jar] = [await findJavaBinary(), await tlaJar()];

  let failed = 0;
  for (const check of checks) {
    const outcome = runTlc(javaBin, jar, check);
    const ok = outcome.result === check.expect;
    if (!ok) failed += 1;
    const got = outcome.result === 'pass' ? 'passes' : `breaks ${outcome.result}`;
    const want = check.expect === 'pass' ? 'pass' : `break ${check.expect}`;
    console.log(
      `${ok ? 'ok  ' : 'FAIL'} ${check.name}: ${got} (${outcome.states} states, ${outcome.seconds.toFixed(1)}s)` +
        (ok ? '' : `, expected to ${want}`),
    );
    if (trace) console.log(outcome.output);
    else if (!ok && outcome.result === 'error') console.log(outcome.output);
    if (outcome.result !== 'pass' && outcome.result !== 'error') console.log(steps(outcome.output));
  }
  console.log(failed === 0 ? 'All checks as expected.' : `${failed} check(s) not as expected.`);
  process.exitCode = failed === 0 ? 0 : 1;
}

await main();
