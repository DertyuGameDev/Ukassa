import { readSettings } from './config.mjs';
import { makeApplication } from './http.mjs';
import { assertCodexLogin } from './codex-model.mjs';

try {
  const settings = await readSettings();
  if (settings.model.provider === 'codex') await assertCodexLogin(settings.model);
  const app = makeApplication(settings);
  let closing = false;
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
      if (closing) return;
      closing = true;
      await app.stop();
    });
  }
  const address = await app.start();
  console.log(JSON.stringify({ event: 'ready', address, mode: settings.mode, model: settings.model.provider }));
} catch (error) {
  if (error.name === 'ZodError') console.error('Configuration schema validation failed');
  else if (error.code === 'ENOENT') console.error('Private configuration file missing');
  else console.error('Startup failed:', error.message);
  process.exitCode = 1;
}
