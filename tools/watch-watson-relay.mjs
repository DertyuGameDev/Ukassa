import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { root, tokenPattern } from '../server/config.mjs';

const loopback = '127.0.0.1';
const startupLimit = 45_000;
const childStopLimit = 6_000;
const publicationInterval = 5 * 60_000;
const registerPath = '/api/v1/internal/relay';
const forwarding = /^(https:\/\/[a-z0-9-]+\.tunnelmole\.net)\s+⟶\s+http:\/\/(?:localhost|127\.0\.0\.1):(\d+)$/iu;
const tunnelEnvironment = [
  'HOME', 'USER', 'LOGNAME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY',
  'https_proxy', 'http_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'TUNNELMOLE_TELEMETRY'
];

class WatchError extends Error {}

function port(env, name) {
  const value = Number(env[name]);
  if (!Number.isInteger(value) || value < 1 || value > 65_535) throw new WatchError(`Set ${name} to the relay port.`);
  return value;
}

async function checkStateDirectory(directory) {
  if (!(await stat(directory).catch(() => null))?.isDirectory()) {
    throw new WatchError('WATSON_STATE_DIRECTORY must point to the existing state directory.');
  }
}

async function configuration(envFile, tunnelFile, publicUrl) {
  if (!envFile || !tunnelFile || !publicUrl) {
    throw new WatchError('Usage: node tools/watch-watson-relay.mjs <relay-env> <tunnelmole-js> <integrator-origin>');
  }
  const env = parseEnv(await readFile(resolve(envFile), 'utf8'));
  const localPort = port(env, 'APP_PORT');
  const publicPort = port(env, 'APP_PUBLIC_PORT');
  if (localPort === publicPort) throw new WatchError('The relay ports must be different.');
  if (!env.WATSON_STATE_DIRECTORY?.trim()) throw new WatchError('Set WATSON_STATE_DIRECTORY.');
  const directory = resolve(root, env.WATSON_STATE_DIRECTORY);
  await checkStateDirectory(directory);
  const key = env.WATSON_STATE_BRIDGE_KEY;
  if (!key || key.length < 32 || !tokenPattern.test(key)) throw new WatchError('Set WATSON_STATE_BRIDGE_KEY.');
  const destination = URL.parse(publicUrl);
  if (!destination || destination.protocol !== 'https:' || destination.pathname !== '/' || destination.username ||
      destination.password || destination.search || destination.hash) throw new WatchError('Use the HTTPS integrator origin.');
  const tunnel = resolve(tunnelFile);
  if (!(await stat(tunnel).catch(() => null))?.isFile()) throw new WatchError('Provide the existing Tunnelmole JavaScript CLI.');
  return { env, key, directory, localPort, publicPort, tunnel, registration: new URL(registerPath, destination) };
}

function bindPort(port) {
  return new Promise((ready, reject) => {
    const listener = createServer((socket) => socket.destroy());
    listener.once('error', () => reject(new WatchError(`Relay port ${port} is unavailable on ${loopback}.`)));
    listener.listen(port, loopback, () => ready(listener));
  });
}

async function releasePort(listener) {
  if (listener.listening) await new Promise((done) => listener.close(done));
}

const checkPort = async (port) => releasePort(await bindPort(port));

function startChild(args, env, captureOutput = false) {
  const child = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', captureOutput ? 'pipe' : 'ignore', 'ignore'] });
  let exited = false;
  const finished = new Promise((done) => {
    const onExit = () => { exited = true; done(); };
    child.once('exit', onExit);
    child.once('error', onExit);
  });
  return {
    stdout: child.stdout, finished,
    async stop() {
      if (exited) return;
      child.kill('SIGTERM');
      await Promise.race([finished, pause(childStopLimit, undefined, { ref: false })]);
      if (exited) return;
      child.kill('SIGKILL');
      await finished;
    }
  };
}

async function assignedOrigin(stdout, port, signal) {
  const lines = createInterface({ input: stdout, crlfDelay: Infinity });
  const close = () => lines.close();
  signal.addEventListener('abort', close, { once: true });
  try {
    signal.throwIfAborted();
    for await (const line of lines) {
      const match = forwarding.exec(line.replace(/\u001b\[[0-9;]*m/gu, '').trim());
      if (match && Number(match[2]) === port) return new URL(match[1]).origin;
    }
    signal.throwIfAborted();
    throw new WatchError('Tunnelmole exited before assigning an HTTPS address.');
  } finally {
    signal.removeEventListener('abort', close);
    lines.close();
    stdout.resume();
  }
}

async function healthy(origin, signal) {
  try {
    const reply = await fetch(new URL('/healthz', origin), {
      cache: 'no-store', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)])
    });
    if (reply.status === 200) return (await reply.json())?.status === 'ready';
    await reply.body?.cancel();
  } catch {}
  return false;
}

function report(event, details = {}) {
  console.log(JSON.stringify({ event, ...details }));
}

async function publish({ registration, key }, origin, signal) {
  try {
    const reply = await fetch(registration, {
      method: 'PUT', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify({ origin })
    });
    await reply.body?.cancel().catch(() => {});
    report(reply.ok ? 'relay_published' : 'relay_publish_retry', { status: reply.status });
    return reply.ok;
  } catch {
    if (!signal.aborted) report('relay_publish_retry');
    return false;
  }
}

async function runRelay(settings, shutdown, interval) {
  const { localPort, publicPort } = settings;
  await checkStateDirectory(settings.directory);
  await checkPort(localPort);
  shutdown.throwIfAborted();
  // Tunnelmole requires a listener before assigning the origin needed by the relay.
  const bootstrap = await bindPort(publicPort);

  const generation = new AbortController();
  const signal = AbortSignal.any([shutdown, generation.signal]);
  const startup = AbortSignal.any([signal, AbortSignal.timeout(startupLimit)]);
  const env = Object.fromEntries(tunnelEnvironment.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
  let tunnel;
  let relay;
  let ready = false;

  try {
    signal.throwIfAborted();
    tunnel = startChild(['--dns-result-order=ipv4first', settings.tunnel, String(publicPort)], env, true);
    tunnel.finished.then(() => generation.abort(new WatchError('Tunnelmole exited.')));
    const origin = await assignedOrigin(tunnel.stdout, publicPort, startup);
    await releasePort(bootstrap);
    signal.throwIfAborted();
    relay = startChild([resolve(root, 'server/main.mjs')], { ...process.env, ...settings.env, APP_PUBLIC_ORIGIN: origin });
    relay.finished.then(() => generation.abort(new WatchError('The relay exited.')));
    while (!await healthy(origin, startup)) await pause(500, undefined, { signal: startup });
    ready = true;

    let publishAfter = 0;
    let failures = 0;
    while (!signal.aborted) {
      if (failures === 0 && Date.now() >= publishAfter && await publish(settings, origin, signal)) {
        publishAfter = Date.now() + publicationInterval;
      }
      await pause(interval, undefined, { signal });
      failures = await healthy(origin, signal) ? 0 : failures + 1;
      if (failures === 2) throw new WatchError('Two consecutive public health checks failed.');
    }
    signal.throwIfAborted();
  } catch (error) {
    if (generation.signal.aborted) throw generation.signal.reason;
    if (!ready && startup.aborted && !shutdown.aborted) throw new WatchError('The relay did not become ready.');
    throw error;
  } finally {
    generation.abort();
    await Promise.all([releasePort(bootstrap), tunnel?.stop(), relay?.stop()]);
  }
}

export async function watchRelay(envFile, tunnelFile, publicUrl, { signal, interval = 10_000, restartDelay = 2_000 } = {}) {
  const shutdown = signal ?? new AbortController().signal;
  const settings = await configuration(envFile, tunnelFile, publicUrl);
  await checkPort(settings.localPort);
  await checkPort(settings.publicPort);
  while (!shutdown.aborted) {
    try { await runRelay(settings, shutdown, interval); }
    catch (error) {
      if (!shutdown.aborted) report('relay_rotate', { reason: error instanceof WatchError ? error.message : 'The relay could not start.' });
    }
    await pause(restartDelay, undefined, { signal: shutdown }).catch(() => {});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  const [envFile, tunnelFile, publicUrl] = process.argv.slice(2);
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  try {
    await watchRelay(envFile, tunnelFile, publicUrl, { signal: shutdown.signal });
  } catch (error) {
    console.error(error instanceof WatchError ? error.message : 'Unable to configure the relay watcher.');
    process.exitCode = 1;
  } finally {
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
  }
}
