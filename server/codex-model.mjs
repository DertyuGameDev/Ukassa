import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppError } from './errors.mjs';

const disabled = [
  'shell_tool', 'shell_snapshot', 'apps', 'plugins', 'hooks',
  'browser_use', 'browser_use_external', 'computer_use', 'in_app_browser',
  'multi_agent', 'multi_agent_v2', 'memories', 'goals', 'image_generation', 'view_image'
];
const inherited = new Set([
  'HOME', 'USER', 'LOGNAME', 'PATH', 'TMPDIR', 'CODEX_HOME',
  'LANG', 'LC_ALL', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY',
  'https_proxy', 'http_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR'
]);

function runCli(binary, args, { cwd, timeout, prompt } = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => inherited.has(name)));
  return new Promise((resolve, reject) => {
    const child = execFile(binary, args, {
      cwd, env, timeout, maxBuffer: 256 * 1024, encoding: 'utf8'
    }, (error, stdout, stderr) => {
      if (error) reject(error);
      else resolve({ stdout, stderr });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}

export async function assertCodexLogin(settings) {
  try {
    const { stdout, stderr } = await runCli(settings.codexBin, [
      '-c', 'forced_login_method="chatgpt"', 'login', 'status'
    ], { timeout: 8500 });
    if (/logged in using chatgpt/i.test(stdout + stderr)) return;
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Для модели Codex установите Codex CLI или укажите MODEL_CODEX_BIN.');
  }
  throw new Error('Для модели Codex требуется активный вход ChatGPT в установленном CLI.');
}

export async function classifyWithCodex(settings, schema, instructions, input, images = [], { maxOutput = 10_000 } = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'otmetka-codex-'));
  try {
    const schemaFile = join(cwd, 'response.json');
    await writeFile(schemaFile, JSON.stringify(schema), { mode: 0o600 });
    const imagePaths = await Promise.all(images.map(async (image, index) => {
      const path = join(cwd, `image-${index}.jpg`);
      await writeFile(path, Buffer.from(image, 'base64'), { mode: 0o600 });
      return path;
    }));
    const args = [
      'exec', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--skip-git-repo-check',
      ...imagePaths.flatMap((path) => ['--image', path]),
      '--sandbox', 'read-only', '--cd', cwd, '--json', '--output-schema', schemaFile,
      '-c', 'forced_login_method="chatgpt"', '-c', 'approval_policy="never"',
      '-c', 'web_search="disabled"', '-c', 'mcp_servers={}', '-c', 'project_doc_max_bytes=0',
      '-c', 'model_reasoning_effort="low"', '-c', 'developer_instructions=' + JSON.stringify(instructions),
      ...disabled.flatMap((feature) => ['--disable', feature]),
      '--enable', 'skip_host_skill_discovery',
      ...(settings.codexModel ? ['--model', settings.codexModel] : []),
      '-'
    ];
    const { stdout } = await runCli(settings.codexBin, args, { cwd, timeout: settings.timeout, prompt: JSON.stringify(input) });
    let content;
    let completed = false;
    for (const line of stdout.split('\n')) {
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      const item = event.item;
      if (item && !['agent_message', 'reasoning', 'error'].includes(item.type)) {
        throw new AppError(503, 'codex_tool', 'Codex прервал разбор. Повторите его с короткой фразой.');
      }
      if (event.type === 'item.completed' && item?.type === 'agent_message') content = item.text;
      if (event.type === 'turn.completed') completed = true;
    }
    if (!completed || typeof content !== 'string' || content.length > maxOutput) {
      throw new AppError(503, 'codex_output', 'Codex не вернул готовый разбор. Повторите запрос.');
    }
    return JSON.parse(content);
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error.killed) throw new AppError(503, 'model_timeout', 'Codex не успел разобрать сообщение. Повторите запрос.');
    if (error.code === 'ENOENT') throw new AppError(503, 'codex_unavailable', 'Codex CLI не найден на этом Mac.');
    throw new AppError(503, 'codex_unavailable', 'Разбор через Codex недоступен. Проверьте вход в ChatGPT и лимит аккаунта.');
  } finally {
    await rm(cwd, { force: true, recursive: true }).catch(() => {});
  }
}

export async function remoteCodex(settings, task, input) {
  let upstreamStatus;
  try {
    const response = await fetch(settings.codexUrl, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(settings.timeout),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + settings.key },
      body: JSON.stringify({ task, input })
    });
    upstreamStatus = response.status;
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Codex host returned ' + upstreamStatus);
    }
    return await response.json();
  } catch (error) {
    const timedOut = ['TimeoutError', 'AbortError'].includes(error.name);
    console.warn(JSON.stringify({ event: 'codex_bridge_failed', task, upstreamStatus, timedOut,
      ...(task === 'conversationReply' && { markdown: !!input?.contextMarkdown }) }));
    throw new AppError(503, timedOut ? 'model_timeout' : 'codex_unavailable', timedOut
      ? 'Codex не успел завершить разбор. Попробуйте ещё раз.'
      : 'Нет связи с Codex. Проверьте компьютер, на котором он запущен.');
  }
}
