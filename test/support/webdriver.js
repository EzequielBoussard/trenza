// Firefox y Safari por WebDriver, el protocolo que hablan los 2 (geckodriver y safaridriver), sin
// dependencias: cada orden es un pedido HTTP con JSON.
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const DRIVERS = {
  firefox: {
    // En las máquinas de GitHub, GECKOWEBDRIVER es la carpeta donde está geckodriver.
    command: process.env.GECKOWEBDRIVER ? join(process.env.GECKOWEBDRIVER, 'geckodriver') : 'geckodriver',
    args: (port) => ['--host', '127.0.0.1', '--port', String(port)],
    capabilities: { browserName: 'firefox', 'moz:firefoxOptions': { args: ['-headless'] } },
  },
  // Safari no tiene modo sin ventana, y en macOS hay que habilitarlo antes: safaridriver --enable.
  safari: {
    command: 'safaridriver',
    args: (port) => ['-p', String(port)],
    capabilities: { browserName: 'safari' },
  },
};

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function call(base, method, path, body) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const { value } = await response.json();
  if (value?.error) throw new Error(`${method} ${path}: ${value.error}: ${value.message}`);
  return value;
}

export async function startDriver(name, { width = 1280, height = 800 } = {}) {
  const driver = DRIVERS[name];
  if (!driver) throw new Error(`WEBDRIVER tiene que ser ${Object.keys(DRIVERS).join(' o ')}, no "${name}"`);
  const port = await freePort();
  const child = spawn(driver.command, driver.args(port), { stdio: 'ignore' });
  const started = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  await started;
  const base = `http://127.0.0.1:${port}`;

  for (let attempt = 0; ; attempt++) {
    try {
      if ((await call(base, 'GET', '/status')).ready !== false) break;
    } catch (error) {
      if (attempt === 100) throw error;
    }
    await pause(100);
  }

  const { sessionId } = await call(base, 'POST', '/session', { capabilities: { alwaysMatch: driver.capabilities } });
  const session = `/session/${sessionId}`;
  await call(base, 'POST', `${session}/window/rect`, { width, height }).catch(() => {});

  const run = (script, ...args) => call(base, 'POST', `${session}/execute/sync`, { script, args });
  return {
    name,
    open: (url) => call(base, 'POST', `${session}/url`, { url }),
    // `expression` es una expresión de JavaScript; con `await` adentro se espera su resultado.
    async evaluate(expression) {
      const result = await call(base, 'POST', `${session}/execute/async`, {
        script: `const done = arguments[0];
          (async () => (${expression}))().then((value) => done({ value }), (error) => done({ failed: String(error) }));`,
        args: [],
      });
      if (result.failed) throw new Error(`${expression}: ${result.failed}`);
      return result.value;
    },
    run,
    async waitFor(expression, timeout = 20000) {
      for (const until = Date.now() + timeout; Date.now() < until; await pause(150)) {
        if (await run(`return Boolean(${expression});`)) return;
      }
      throw new Error(`no se cumplió: ${expression}`);
    },
    async quit() {
      await call(base, 'DELETE', session).catch(() => {});
      child.kill();
    },
  };
}
