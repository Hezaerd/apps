// Drive Cozycal in headless Chrome over the DevTools protocol, with real touch, mouse and key input.
// Use it when the T3 preview tab cannot be shown: a hidden tab renders no frames, so nothing animates.
//
//   import { launch } from '../../../.claude/skills/verify-cozycal/scripts/headless.mjs';
//   const page = await launch({ width: 390, height: 844, touch: true });
//   await page.goto(`http://localhost:${port}/`);
//   await page.tap('button', '+ Ajouter un créneau');
//   await page.close();
//
// Every launch gets an empty profile, so the page starts with no data. Coordinates are CSS pixels.

/* oxlint-disable no-await-in-loop -- input events and polls must happen in order */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BROWSERS = {
  win32: [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ],
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ],
  linux: [
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ],
};

const KEYS = {
  Enter: { code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Escape: { code: 'Escape', windowsVirtualKeyCode: 27 },
  Tab: { code: 'Tab', windowsVirtualKeyCode: 9 },
  Backspace: { code: 'Backspace', windowsVirtualKeyCode: 8 },
  End: { code: 'End', windowsVirtualKeyCode: 35 },
};

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const connectionClosed = () => new Error('browser connection closed');

const freePort = () =>
  new Promise((done, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });

function findBrowser() {
  const override = process.env.CHROME_PATH;
  if (override) {
    if (!existsSync(override)) throw new Error(`CHROME_PATH does not exist: ${override}`);
    return override;
  }
  const found = (BROWSERS[process.platform] ?? []).find((path) => existsSync(path));
  if (!found) throw new Error('no Chrome or Edge found; set CHROME_PATH to a Chromium binary');
  return found;
}

export async function launch({ width = 390, height = 844, touch = true } = {}) {
  const binary = findBrowser();
  const port = await freePort();
  const profile = mkdtempSync(join(tmpdir(), 'cozycal-headless-'));
  let browser;
  try {
    browser = spawn(
      binary,
      [
        '--headless=new',
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        'about:blank',
      ],
      { stdio: 'ignore' },
    );
  } catch (error) {
    rmSync(profile, { recursive: true, force: true });
    throw new Error(`could not start ${binary} (${error.message})`, { cause: error });
  }
  let spawnError = null;
  const exited = new Promise((done) => {
    browser.once('exit', done);
    browser.once('error', (error) => {
      spawnError = error;
      done();
    });
  });

  // A script that throws without closing still must not leave a browser or its profile behind.
  // The browser's child processes write to the profile until they die, so the whole tree goes
  // first.
  const onProcessExit = () => {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(browser.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      browser.kill('SIGKILL');
    }
    // The folder stays locked for a moment after the processes die, and `exit` cannot await.
    const pause = new Int32Array(new SharedArrayBuffer(4));
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        rmSync(profile, { recursive: true, force: true });
        return;
      } catch {
        Atomics.wait(pause, 0, 0, 150);
      }
    }
  };
  process.once('exit', onProcessExit);

  /** Stops the browser and removes its profile. Never throws: a leftover folder is not a failed run. */
  async function discard() {
    process.off('exit', onProcessExit);
    browser.kill();
    // The profile stays locked until every browser process is gone.
    let giveUp;
    await Promise.race([
      exited,
      new Promise((done) => {
        giveUp = setTimeout(done, 5000);
      }),
    ]);
    clearTimeout(giveUp);
    try {
      await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch (error) {
      console.warn(`headless: left ${profile} behind (${error.code ?? error.message})`);
    }
  }

  let debugPage;
  for (let attempt = 0; attempt < 75 && !debugPage; attempt++) {
    await sleep(200);
    if (spawnError) break;
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      debugPage = pages.find((page) => page.type === 'page');
    } catch {
      // The browser is not listening yet.
    }
  }
  if (!debugPage) {
    await discard();
    const why = spawnError ? ` (${spawnError.message})` : '';
    throw new Error(`headless browser did not start: ${binary}${why}`);
  }

  const socket = new WebSocket(debugPage.webSocketDebuggerUrl);
  await new Promise((opened, failed) => {
    socket.addEventListener('open', opened, { once: true });
    socket.addEventListener('error', failed, { once: true });
  });
  const pending = new Map();
  let lastId = 0;
  socket.addEventListener('message', (message) => {
    const data = JSON.parse(message.data);
    const waiter = pending.get(data.id);
    if (!waiter) return;
    pending.delete(data.id);
    if (data.error) waiter.reject(new Error(data.error.message));
    else waiter.resolve(data.result);
  });

  // A closed socket drops what is sent to it without an error. A command waiting on it, or sent
  // after it closed, would never settle, and node would exit with no message.
  socket.addEventListener('close', () => {
    for (const waiter of pending.values()) waiter.reject(connectionClosed());
    pending.clear();
  });

  /** Sends one DevTools protocol command. */
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (socket.readyState !== WebSocket.OPEN) {
        reject(connectionClosed());
        return;
      }
      const id = ++lastId;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });

  /** Runs a JavaScript expression in the page and returns its value. Promises are awaited. */
  async function evaluate(expression) {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    }
    return result.value;
  }

  async function waitFor(expression, timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await evaluate(`!!(${expression})`)) return;
      await sleep(50);
    }
    throw new Error(`timed out waiting for: ${expression}`);
  }

  /**
   * `touch: true` is a phone: touch events, coarse pointer, overlay scrollbars. A page already
   * loaded keeps `'ontouchstart' in window` as it was until the next `goto`.
   */
  async function viewport(nextWidth, nextHeight, { touch: isTouch = touch } = {}) {
    await send('Emulation.setDeviceMetricsOverride', {
      width: nextWidth,
      height: nextHeight,
      deviceScaleFactor: 2,
      mobile: isTouch,
    });
    await send('Emulation.setTouchEmulationEnabled', { enabled: isTouch, maxTouchPoints: 1 });
  }

  async function goto(url) {
    await send('Page.navigate', { url });
    // Vite reloads the page once after it optimizes a new dependency, which would drop the first
    // input. The page is ready when it has rendered and has not reloaded for a moment.
    const rendered = `document.readyState === 'complete' && !!document.querySelector('#root > *')`;
    for (let attempt = 0; attempt < 40; attempt++) {
      await waitFor(rendered, 20000);
      const origin = await evaluate('performance.timeOrigin');
      await sleep(500);
      if ((await evaluate(rendered)) && (await evaluate('performance.timeOrigin')) === origin) {
        return;
      }
    }
    throw new Error(`page kept reloading: ${url}`);
  }

  /**
   * Centre of the first element matching `selector`, or the first whose trimmed text is `text`.
   * It waits for the element to stop moving, so a tap on a sheet that is still sliding in lands
   * where the sheet ends up. An element that never rests is taken where it is after about 4 s. It throws
   * when the centre is off screen, where no input would land.
   */
  async function point(selector, text) {
    const name = `${selector}${text ? ` "${text}"` : ''}`;
    const read = `(() => {
      const element = [...document.querySelectorAll(${JSON.stringify(selector)})].find(
        (candidate) => ${text === undefined ? 'true' : `candidate.textContent.trim() === ${JSON.stringify(text)}`},
      );
      if (!element) return null;
      element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const box = element.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2, w: innerWidth, h: innerHeight };
    })()`;
    let found = await evaluate(read);
    for (let attempt = 0; found && attempt < 60; attempt++) {
      await sleep(50);
      const next = await evaluate(read);
      const still = next && Math.abs(next.x - found.x) < 0.5 && Math.abs(next.y - found.y) < 0.5;
      found = next;
      if (still) break;
    }
    if (!found) throw new Error(`no element for ${name}`);
    const { x, y, w, h } = found;
    if (x < 0 || y < 0 || x > w || y > h) {
      throw new Error(`${name} is off screen at ${Math.round(x)}, ${Math.round(y)} in ${w}x${h}`);
    }
    return [x, y];
  }

  const at = (target, text) => (Array.isArray(target) ? target : point(target, text));

  const touchEvent = (type, x, y) =>
    send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
    });

  const mouseEvent = (type, x, y, buttons) =>
    send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });

  /** A finger tap on a selector (optionally by text) or on an `[x, y]` point. */
  async function tap(target, text) {
    const [x, y] = await at(target, text);
    await touchEvent('touchStart', x, y);
    await sleep(40);
    await touchEvent('touchEnd', x, y);
    await sleep(60);
  }

  /** A mouse click on a selector (optionally by text) or on an `[x, y]` point. */
  async function click(target, text) {
    const [x, y] = await at(target, text);
    await mouseEvent('mouseMoved', x, y, 0);
    await mouseEvent('mousePressed', x, y, 1);
    await mouseEvent('mouseReleased', x, y, 0);
    await sleep(60);
  }

  /** Types into the focused field. */
  const type = (text) => send('Input.insertText', { text });

  /** Presses one of the keys in `KEYS` on the focused element. */
  async function press(key) {
    const event = KEYS[key];
    if (!event) throw new Error(`unknown key ${key}; add it to KEYS`);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, ...event });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, ...event });
  }

  async function drive(move, from, to, { durationMs, steps, sample }) {
    const samples = [];
    for (let step = 1; step <= steps; step++) {
      if (durationMs) await sleep(durationMs / steps);
      const x = from[0] + ((to[0] - from[0]) * step) / steps;
      const y = from[1] + ((to[1] - from[1]) * step) / steps;
      await move(x, y);
      if (sample) {
        samples.push({
          moved: [Math.round(x - from[0]), Math.round(y - from[1])],
          value: await evaluate(sample),
        });
      }
    }
    return samples;
  }

  /**
   * A finger drag between two `[x, y]` points. `sample` is an expression read after each move,
   * while the finger is still down. `hold: true` leaves the finger down; end it with another drag
   * from `to`. `tookMs` is the real duration: timers are coarse, so a short drag runs slower than
   * `durationMs` asks. Use `durationMs: 0` for the fastest flick.
   */
  async function drag(from, to, { durationMs = 400, steps = 16, sample, hold = false } = {}) {
    const started = performance.now();
    await touchEvent('touchStart', from[0], from[1]);
    const samples = await drive((x, y) => touchEvent('touchMove', x, y), from, to, {
      durationMs,
      steps,
      sample,
    });
    const tookMs = Math.round(performance.now() - started);
    if (!hold) await touchEvent('touchEnd', to[0], to[1]);
    return { samples, tookMs };
  }

  /** The same drag with the left mouse button. */
  async function mouseDrag(from, to, { durationMs = 200, steps = 10, sample } = {}) {
    await mouseEvent('mousePressed', from[0], from[1], 1);
    const samples = await drive((x, y) => mouseEvent('mouseMoved', x, y, 1), from, to, {
      durationMs,
      steps,
      sample,
    });
    await mouseEvent('mouseReleased', to[0], to[1], 0);
    return { samples };
  }

  /** `path` is a file path, or a file URL such as `new URL('./evidence/x.png', import.meta.url)`. */
  async function screenshot(path) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path, Buffer.from(data, 'base64'));
    return path;
  }

  let closing;
  /** Safe to call twice, and after the browser died by itself. */
  function close() {
    closing ??= (async () => {
      await send('Browser.close').catch(() => {});
      socket.close();
      await discard();
    })();
    return closing;
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await viewport(width, height);

  return {
    send,
    evaluate,
    waitFor,
    viewport,
    goto,
    point,
    tap,
    click,
    type,
    press,
    drag,
    mouseDrag,
    screenshot,
    close,
    sleep,
  };
}
