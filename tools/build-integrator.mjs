import { execFile } from 'node:child_process';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const run = promisify(execFile);
const archiveRoot = 'watson-ai-integrator';
const timestamp = new Date('2000-01-01T00:00:00Z');
const extensionDependencies = new Set(['lottie-web']);
const runtimeFiles = [
  '.agents/skills/LICENSE.apache-2.0',
  '.agents/skills/README.md',
  '.agents/skills/call-prep/SKILL.md',
  '.agents/skills/close-plan/SKILL.md',
  '.agents/skills/draft-outreach/SKILL.md',
  '.agents/skills/handle-objection/SKILL.md',
  '.agents/skills/marketing-sales/SKILL.md',
  'api/index.mjs',
  'config/api-dialogue.json',
  'config/api-dialogue-official.json',
  'config/businesses.example.json',
  'config/catalog-ateliye.json',
  'config/catalog-kurs.json',
  'config/catalog-kurs-official-test.json',
  'config/catalog-watson-demo.json',
  'demo/api.html',
  'demo/demo.css',
  'demo/demo.js',
  'demo/docs.css',
  'demo/index.html',
  'sdk/README.md',
  'sdk/index.d.ts',
  'sdk/index.js',
  'sdk/package.json',
  'tools/api-demo.mjs',
  'tools/mcp-smoke.mjs',
  'tools/model-check.mjs',
  'tools/watch-watson-relay.mjs',
  'vercel.json'
];

const json = (value) => JSON.stringify(value, null, 2) + '\n';

async function sourceFile(path) {
  const file = join(root, path);
  if (!(await lstat(dirname(file))).isDirectory() || !(await lstat(file)).isFile()) {
    throw new Error('Expected a regular source file at ' + path);
  }
  return file;
}

async function packageFiles() {
  const manifest = JSON.parse(await readFile(await sourceFile('package.json'), 'utf8'));
  const lock = JSON.parse(await readFile(await sourceFile('package-lock.json'), 'utf8'));
  const dependencies = Object.fromEntries(Object.entries(manifest.dependencies)
    .filter(([name]) => !extensionDependencies.has(name)));
  const scripts = {
    start: 'node --env-file=.env.example --env-file-if-exists=.env.local server/main.mjs',
    'test:model': manifest.scripts['test:model'],
    'smoke:mcp': manifest.scripts['smoke:mcp'],
    'demo:api': manifest.scripts['demo:api']
  };
  const runtime = {
    name: manifest.name, version: manifest.version, private: true, type: manifest.type,
    engines: manifest.engines, scripts, dependencies, ...(manifest.overrides && { overrides: manifest.overrides })
  };
  const lockedRoot = { ...lock.packages[''], dependencies };
  delete lockedRoot.devDependencies;
  const packages = { '': lockedRoot };
  for (const [path, metadata] of Object.entries(lock.packages)) {
    if (path && !metadata.dev && !extensionDependencies.has(path.slice('node_modules/'.length))) packages[path] = metadata;
  }
  const template = await readFile(await sourceFile('.env.example'), 'utf8');
  for (const line of template.split(/\r?\n/u)) {
    const value = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/u.exec(line);
    if (value && /(?:_TOKEN(?:_|$)|_KEY(?:_|$)|_SECRET(?:_|$)|_PASSWORD(?:_|$))/u.test(value[1]) && value[2]) {
      throw new Error('Environment example must use a blank value for ' + value[1]);
    }
  }
  const env = template
    .replace(/^# Codex uses an existing local ChatGPT login.*$/mu, '# The fixture model runs locally without a service account.')
    .replace(/^APP_MODE=.*$/mu, 'APP_MODE=fixture')
    .replace(/^MODEL_PROVIDER=.*$/mu, 'MODEL_PROVIDER=fixture');
  return {
    'package.json': json(runtime),
    'package-lock.json': json({ ...lock, packages }),
    '.env.example': env
  };
}

export async function buildIntegrator(output = join(root, 'deliverables', archiveRoot + '.zip')) {
  const destination = resolve(output);
  if (!destination.endsWith('.zip')) throw new Error('The output path must end in .zip.');
  await mkdir(dirname(destination), { recursive: true });
  const temporary = await mkdtemp(join(dirname(destination), '.' + archiveRoot + '-'));
  try {
    const server = await readdir(join(root, 'server'), { withFileTypes: true });
    const inputs = [
      ...runtimeFiles,
      ...server.filter((entry) => entry.name.endsWith('.mjs')).map(({ name }) => 'server/' + name)
    ];
    const generated = await packageFiles();
    const files = [...inputs, ...Object.keys(generated)].sort();
    for (const path of files) {
      const target = join(temporary, archiveRoot, path);
      await mkdir(dirname(target), { recursive: true });
      if (Object.hasOwn(generated, path)) await writeFile(target, generated[path]);
      else await copyFile(await sourceFile(path), target);
      await chmod(target, 0o644);
      await utimes(target, timestamp, timestamp);
    }
    const zip = join(temporary, archiveRoot + '.zip');
    await run('zip', ['-q', '-X', '-9', zip, ...files.map((path) => archiveRoot + '/' + path)], {
      cwd: temporary, env: { ...process.env, TZ: 'UTC' }
    });
    await rename(zip, destination);
    return destination;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(await buildIntegrator(process.argv[2]));
}
