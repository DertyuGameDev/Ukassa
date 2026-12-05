import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readSettings, root } from '../server/config.mjs';
import { assertCodexLogin } from '../server/codex-model.mjs';
import { makeApplication } from '../server/http.mjs';
import { Knowledge } from '../server/knowledge.mjs';

const settings = await readSettings({
  APP_MODE: 'fixture', MODEL_PROVIDER: 'codex', MODEL_CODEX_BIN: process.env.MODEL_CODEX_BIN,
  APP_PORT: process.env.APP_PORT || '49173', DATA_DIR: process.env.SCHOOL_DEMO_DATA_DIR || '.local/school-demo',
  MODEL_TIMEOUT_MS: '55000'
});
settings.localSafari = true;
const org = settings.orgs.get('kurs');
org.name = 'Школа «Бурмалды»';
org.catalogPath = join(root, 'config/catalog-burmaldy-demo.json');

await assertCodexLogin(settings.model);
const app = makeApplication(settings);
try {
  const knowledge = new Knowledge(app.store, settings);
  if (!knowledge.status(org).registered) knowledge.register(org, org.storeRef);
  if (!knowledge.details(org).sources.length) {
    const bytes = await readFile(join(root, 'docs/demo/burmaldy-school.txt'));
    await knowledge.upload(org, { id: randomUUID(), name: 'Бурмалды.txt', mime: 'text/plain',
      size: bytes.length, offset: 0, data: bytes.toString('base64') });
  }
  const origin = await app.start({ port: settings.port, worker: false });
  console.log(JSON.stringify({ origin, provider: settings.model.provider, mode: settings.mode }));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void app.stop());
} catch (error) {
  await app.stop();
  throw error;
}
