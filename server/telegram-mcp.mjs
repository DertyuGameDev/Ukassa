import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';
import { digest } from './config.mjs';
import { AppError } from './errors.mjs';

const pageSize = 200;
const toolTimeout = 12_000;
const responseBytes = 3_900_000;
const messageId = z.number().int().positive();
const media = z.enum(['photo', 'voice', 'audio', 'video', 'video_note', 'sticker', 'document', 'other']);
const peerId = z.string().regex(/^-?[1-9]\d{0,15}$/).refine((value) => Number.isSafeInteger(Number(value)));
export const telegramHistoryFields = { peer: peerId, beforeId: messageId.optional() };
export const telegramHistoryResult = z.strictObject({
  messages: z.array(z.strictObject({
    id: messageId, role: z.enum(['buyer', 'staff']), text: z.string().max(8192), media: media.optional()
  })).max(pageSize),
  nextBeforeId: messageId.nullable()
});

const bratanHistory = z.object({
  chat_id: z.number().int(),
  count: z.number().int().min(0).max(pageSize),
  messages: z.array(z.object({
    id: messageId, chat_id: z.number().int(), out: z.boolean(), text: z.string().max(8192), media: media.nullish()
  })).max(pageSize)
});

function unavailable() {
  return new AppError(503, 'telegram_unavailable', 'История Telegram через Bratan сейчас недоступна.');
}

function notReadable() {
  return new AppError(403, 'telegram_not_readable', 'В Bratan закрыто чтение этого диалога.');
}

export function hasTelegramHistory(config, org, actor) {
  return Boolean(config && config.org === org && config.actor === actor);
}

function checkedPage(result, beforeId) {
  const parsed = telegramHistoryResult.safeParse(result);
  if (!parsed.success) throw unavailable();
  const { messages, nextBeforeId } = parsed.data;
  const chronological = messages.every(({ id }, index) =>
    (!index || messages[index - 1].id < id) && (beforeId === undefined || id < beforeId));
  if (!chronological || nextBeforeId !== (messages.length === pageSize ? messages[0].id : null) ||
      Buffer.byteLength(JSON.stringify(parsed.data)) > responseBytes) throw unavailable();
  return parsed.data;
}

function decodeToolResult(result) {
  const content = result.content?.filter((item) => item.type === 'text') || [];
  if (result.isError) {
    if (content.some(({ text }) => /chat_not_readable|не разреш[её]н для чтения/iu.test(text))) throw notReadable();
    throw unavailable();
  }
  if (result.structuredContent !== undefined) return result.structuredContent;
  if (content.length !== 1) throw unavailable();
  return JSON.parse(content[0].text);
}

async function localHistory(config, { peer, beforeId }) {
  const client = new Client({ name: 'watson-telegram-history', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: config.command, cwd: config.directory, stderr: 'ignore',
    env: { BRATAN_TOKEN: config.token, BRATAN_DAEMON_URL: config.daemonUrl }
  });
  const signal = AbortSignal.timeout(toolTimeout);
  try {
    await client.connect(transport, { signal, timeout: toolTimeout });
    const result = await client.callTool({ name: 'get_chat_history', arguments: {
      chat: peer, limit: pageSize, ...(beforeId !== undefined && { before_id: beforeId })
    } }, undefined, { signal, timeout: toolTimeout });
    const decoded = bratanHistory.safeParse(decodeToolResult(result));
    if (!decoded.success || String(decoded.data.chat_id) !== peer || decoded.data.count !== decoded.data.messages.length ||
        decoded.data.messages.some(({ chat_id }) => String(chat_id) !== peer)) throw unavailable();
    const messages = decoded.data.messages.sort((a, b) => a.id - b.id).map(({ id, out, text, media }) => ({
      id, role: out ? 'staff' : 'buyer', text, ...(media && { media })
    }));
    return checkedPage({ messages, nextBeforeId: messages.length === pageSize ? messages[0].id : null }, beforeId);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw unavailable();
  } finally {
    await client.close().catch(() => {});
  }
}

async function remoteHistory(config, input) {
  try {
    const response = await fetch(config.url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(toolTimeout + 5000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.key },
      body: JSON.stringify(input)
    });
    if (!response.ok) {
      if (response.status === 403 && (await response.json())?.code === 'telegram_not_readable') throw notReadable();
      await response.body?.cancel().catch(() => {});
      throw unavailable();
    }
    return checkedPage(await response.json(), input.beforeId);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw unavailable();
  }
}

export function readTelegramHistory(config, input, beforeRead) {
  if (!config) throw new AppError(404, 'telegram_disabled', 'Чтение Telegram через Bratan не подключено.');
  if (!hasTelegramHistory(config, input.org, input.actor)) {
    throw new AppError(403, 'telegram_scope', 'У вас нет доступа к истории Telegram этого бизнеса.');
  }
  if (input.chat !== digest('weba:' + input.peer + ':main')) {
    throw new AppError(403, 'telegram_chat', 'Идентификатор Telegram не совпадает с текущим диалогом.');
  }
  beforeRead?.();
  return config.remote ? remoteHistory(config.remote, input) : localHistory(config.local, input);
}
