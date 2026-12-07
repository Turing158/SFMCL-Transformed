import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const linux = process.platform === 'linux';
export const timeoutScale = Number(process.env.SFMCL_TEST_TIMEOUT_SCALE ?? 1);
assert.ok(Number.isSafeInteger(timeoutScale) && timeoutScale >= 1 && timeoutScale <= 20,
  'SFMCL_TEST_TIMEOUT_SCALE must be an integer from 1 to 20');

export async function waitUntil(description, read, timeout = 30000) {
  const end = Date.now() + timeout * timeoutScale;
  while (Date.now() < end) {
    const result = await read();
    if (result) return result;
    await sleep(200);
  }
  throw new Error('Timed out waiting for ' + description);
}

// The packaged startup screen offers a reload after a cold-start timeout.
export async function waitForLauncher(view) {
  let retried = false;
  let failedDocument;
  await waitUntil('visible launcher', async () => {
    const startup = await view.evaluate(() => ({
      ready: !!document.querySelector('.launch-primary') && !document.documentElement.hasAttribute('data-startup'),
      error: document.querySelector('#startup-screen[data-state="error"] #startup-error-message')?.textContent,
      documentStarted: performance.timeOrigin,
    }));
    if (startup.ready) return true;
    if (startup.error) {
      // A slow WebKit process can still expose the old error after the retry
      // click has been queued. Only a new document can report a second failure.
      if (retried && startup.documentStarted === failedDocument) return false;
      if (retried) throw new Error(startup.error);
      retried = true;
      failedDocument = startup.documentStarted;
      console.log(startup.error + ' Retrying the launcher window.');
      await view.evaluate(() => { setTimeout(() => document.getElementById('startup-retry').click(), 100); });
      await sleep(2000);
    }
    return false;
  }, 180_000);
  return retried;
}

async function unusedPort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function settlesWithin(work, timeout) {
  let timer;
  try {
    return await Promise.race([
      work.then(() => true),
      new Promise(resolve => { timer = setTimeout(resolve, timeout, false); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function stopWebviewProcess(child, exited, grace = 5000) {
  if (!child.pid || child.exitCode !== null || child.signalCode) return;
  const signal = name => {
    try {
      if (linux) process.kill(-child.pid, name);
      else child.kill(name);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  };
  signal('SIGTERM');
  if (await settlesWithin(exited, grace)) return;
  signal('SIGKILL');
  if (await settlesWithin(exited, grace)) return;
  child.unref();
  throw new Error('Desktop automation process did not exit after SIGKILL');
}

export async function withWebview(executable, cwd, env, exercise) {
  const port = await unusedPort();
  const address = 'http://127.0.0.1:' + port;
  const child = linux
    ? spawn('WebKitWebDriver', ['--host=127.0.0.1', '--port=' + port], {
        cwd, env: { ...env, TAURI_WEBVIEW_AUTOMATION: 'true' }, stdio: 'inherit', detached: true,
      })
    : spawn(executable, [], {
        cwd, env: { ...env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port }, windowsHide: true, stdio: 'inherit',
      });
  const exited = once(child, 'exit');
  // Attach a rejection handler immediately in case the executable could not start.
  exited.catch(() => {});
  let session = '';
  let browser;
  async function webdriver(method, route, body, timeout = 60000 * timeoutScale) {
    const response = await fetch(address + route, {
      method, headers: { 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(timeout),
    });
    const { value } = await response.json();
    if (!response.ok) throw new Error(method + ' ' + route + ': ' + JSON.stringify(value));
    return value;
  }
  try {
    await waitUntil('desktop automation endpoint', async () => {
      if (!child.pid || child.exitCode !== null) throw new Error('Could not start ' + (linux ? 'WebKitWebDriver' : executable));
      return fetch(address + (linux ? '/status' : '/json/version')).then(r => r.ok, () => false);
    });
    if (linux) {
      const result = await webdriver('POST', '/session', {
        capabilities: { alwaysMatch: {
          'webkitgtk:browserOptions': { binary: executable, args: [] },
          timeouts: { script: 30000 * timeoutScale },
        } },
      });
      session = '/session/' + result.sessionId;
      await exercise({
        windowHandles: () => webdriver('GET', session + '/window/handles'),
        async selectWindow() {
          const handles = await webdriver('GET', session + '/window/handles');
          if (!handles.length) return false;
          await webdriver('POST', session + '/window', { handle: handles[0] });
          return handles[0];
        },
        async evaluate(fn, argument = null) {
          const reply = await webdriver('POST', session + '/execute/async', {
            script: 'const done=arguments[1]; Promise.resolve().then(() => (' + fn.toString() +
              ')(arguments[0])).then(value => done({value}), error => done({error:String(error)}));',
            args: [argument],
          });
          if (reply.error) throw new Error(reply.error);
          return reply.value;
        },
        async screenshot(file) {
          await writeFile(file, Buffer.from(await webdriver('GET', session + '/screenshot'), 'base64'));
        },
      });
    } else {
      const { chromium } = await import('@playwright/test');
      browser = await chromium.connectOverCDP(address);
      const context = browser.contexts()[0];
      const page = context.pages()[0] ?? await context.waitForEvent('page');
      await page.waitForURL(url => url.protocol !== 'about:', { waitUntil: 'domcontentloaded' });
      await exercise({
        evaluate: (fn, arg) => page.evaluate(fn, arg),
        screenshot: file => page.screenshot({ path: file }),
      }, child.pid);
      await waitUntil('normal application exit', () => child.exitCode !== null);
      assert.equal(child.exitCode, 0);
    }
  } finally {
    if (session) await webdriver('DELETE', session, undefined, 10000).catch(() => {});
    if (browser) await settlesWithin(browser.close().catch(() => {}), 5000);
    await stopWebviewProcess(child, exited);
  }
}
