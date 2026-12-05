import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { root } from '../server/config.mjs';

export async function build({ fixture = false, telegramDemo = false, origin, port = 49173, output } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid app port');
  const remote = origin ? new URL(origin) : null;
  if (remote && (remote.protocol !== 'https:' || remote.pathname !== '/' ||
      remote.username || remote.password || remote.search || remote.hash || fixture || telegramDemo)) {
    throw new Error('Use an HTTPS origin without a path for the public extension');
  }
  const source = join(root, 'extension');
  const localChat = fixture || telegramDemo;
  const target = output || join(root, 'dist', remote ? 'extension-public'
    : telegramDemo ? 'extension-telegram' : fixture ? 'extension-fixture' : 'extension');
  await mkdir(target, { recursive: true });
  await cp(source, target, { recursive: true });
  const lottie = join(root, 'node_modules', 'lottie-web');
  await cp(join(lottie, 'build', 'player', 'esm', 'lottie_light_canvas.min.js'), join(target, 'sticker-renderer.js'));
  await cp(join(lottie, 'LICENSE.md'), join(target, 'sticker-renderer.LICENSE.md'));
  const manifest = JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8'));
  if (localChat) {
    manifest.name += telegramDemo ? ' · локальный тест' : ' · стенд';
    manifest.content_scripts[0].matches.push('http://127.0.0.1/demo/*');
    manifest.web_accessible_resources[0].matches.push('http://127.0.0.1/*');
  }
  if (remote) {
    manifest.key = JSON.parse(await readFile(join(root, 'config/extension-public-key.json'), 'utf8')).key;
    manifest.host_permissions = ['https://' + remote.hostname + '/*'];
    manifest.name += ' · HTTPS';
  }
  await writeFile(join(target, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  await writeFile(join(target, 'runtime-config.js'), 'const OT_CONFIG = Object.freeze(' +
    JSON.stringify({ origin: remote?.origin || 'http://127.0.0.1:' + port, fixture: localChat, telegramDemo, remote: !!remote }) + ');\n');
  return target;
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
  const portArg = process.argv.find((arg) => arg.startsWith('--port='));
  const urlArg = process.argv.find((arg) => arg.startsWith('--origin='));
  console.log(await build({ fixture: process.argv.includes('--fixture'), telegramDemo: process.argv.includes('--telegram-demo'),
    origin: urlArg?.slice(9), port: portArg ? Number(portArg.slice(7)) : 49173 }));
}
