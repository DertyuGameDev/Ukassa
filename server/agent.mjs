import { formatMoney, readCatalog, reportedPrices, normalized } from './catalog.mjs';
import { LanguageModel, evidencePresent, includesName, singleStudent } from './model.mjs';

const statusText = {
  draft: ['Условия проверены', 'Проверьте расчёт и подтвердите создание ссылки.'],
  sending: ['Создаём платёж', 'Ссылка появится после ответа MCP.'],
  unknown: ['Результат уточняется', 'Сверяем исходную попытку. Дождитесь результата или запустите проверку.'],
  review: ['Нужна сверка', 'Передайте номер операции администратору для сверки с магазином.'],
  rejected: ['Платёж не создан', 'Проверьте подключение магазина и заново согласуйте заказ.'],
  pending: ['Платёж ожидается', 'Вставьте ссылку в черновик. Статус обновится после сверки.'],
  waiting_for_capture: ['Ожидается завершение оплаты', 'Сервис проверит следующий статус.'],
  verifying: ['Проверяем завершение', 'Оплату подтвердит отдельная сверка магазина.'],
  succeeded: ['Сделка завершена', 'Отправьте покупателю подтверждение оплаты.'],
  canceled: ['Платёж отменён', 'Уточните намерение покупателя и согласуйте новый платёж.']
};

const quantityWords = {
  один: 1, одно: 1, одного: 1, одна: 1, одну: 1, двоих: 2, двоим: 2, двух: 2, два: 2, две: 2,
  трое: 3, троих: 3, три: 3, четыре: 4, четверых: 4, пять: 5, пятерых: 5,
  шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10
};

const ellipsis = (order) => '№ ' + order.id.slice(0, 8).toUpperCase();

function quantityValue(term) {
  return /^[1-9]\d?$/.test(term) ? Number(term) : quantityWords[term];
}

function explicitQuantity(messages, targetId) {
  const seatWords = /(?:^|[^\p{L}\p{N}])([1-9]\d?|[а-я]+)\s+(?:мест(?:о|а)?|человек(?:а)?|участник(?:а|ов)?)(?=$|[^\p{L}\p{N}])/gu;
  const personWords = /(?:^|[^\p{L}])(?:на|для)\s+(двоих|троих|четверых|одного|пятерых|двоим)(?=$|[^\p{L}])/gu;
  const target = messages.find(({ id }) => id === targetId);
  const known = (group) => new Set(group.flatMap(({ text }) => [seatWords, personWords].flatMap((pattern) =>
    [...normalized(text).matchAll(pattern)].map((match) => quantityValue(match[1])).filter(Boolean))));
  const fromTarget = known(target ? [target] : []);
  const candidates = fromTarget.size ? fromTarget : known(messages);
  return { ambiguous: candidates.size > 1, value: candidates.size === 1 ? [...candidates][0] : null };
}

function quantitySupported(line, messages, itemCount, terms) {
  const part = line.quantityEvidence;
  if (!line.quantity || !evidencePresent(messages, part)) return false;
  const tokens = normalized(part).match(/[\p{L}\d]+/gu) || [];
  const values = tokens.map(quantityValue).filter(Boolean);
  if (line.quantity === 1 && itemCount === 1 && /(?:курс|ученик|заняти)/iu.test(terms) && singleStudent.test(part)) {
    const buyers = messages.filter(({ role }) => role === 'buyer');
    return buyers.some(({ text }) => {
      const student = text.match(singleStudent);
      return student && normalized(text).includes(normalized(part));
    }) && !buyers.some(({ text }) => /(?:дво[еи]|тро[еи]|дет[ией]+|сын\p{L}*\s+и\s+доч\p{L}*|двух\s+ученик)/iu.test(text));
  }
  return values.length === 1 && values[0] === line.quantity;
}

function sourceFor(catalog, id) {
  return { name: catalog.source, id, version: catalog.version, updatedAt: catalog.updatedAt };
}

function checkLines(output, catalog, messages, targetId, purchase) {
  const lines = [];
  const counts = output.items.length === 1 ? explicitQuantity(messages, targetId) : { ambiguous: false, value: null };
  if (purchase && counts.ambiguous) return null;
  const qtyEvidence = new Set();
  for (const found of output.items) {
    const entry = catalog.byId.get(found.id);
    if (!entry || ![entry.name, ...entry.aliases].some((name) => messages.some(({ text }) => includesName(text, name))) ||
        lines.some((line) => line.id === found.id)) return null;
    const quantity = counts.value ?? (quantitySupported(found, messages, output.items.length, entry.terms) ? found.quantity : null);
    if (purchase && (quantity === null || (output.items.length > 1 && qtyEvidence.has(found.quantityEvidence)))) return null;
    qtyEvidence.add(found.quantityEvidence);
    lines.push({ id: entry.id, name: entry.name, quantity, unitMinor: entry.unitMinor, currency: entry.currency,
      available: entry.available, terms: entry.terms, source: sourceFor(catalog, entry.id) });
  }
  return lines;
}

function checkPrices(output, messages, items, amountMinor) {
  const conflicts = [];
  const references = [];
  for (const reported of reportedPrices(messages)) {
    const declared = output.prices.find(({ evidence }) =>
      normalized(evidence).includes(normalized(reported.quote)) || normalized(reported.quote).includes(normalized(evidence)));
    const single = items.length === 1;
    const same = single && items[0].quantity === 1;
    const text = messages.find(({ id }) => id === reported.messageId).text;
    const explicitUnit = /за (?:место|одного|одну|каждого|единицу|участника)|с человека/iu.test(text);
    const explicitTotal = /(?:итого|всего|за (?:двоих|всех|весь заказ))/iu.test(text);
    const scope = explicitUnit && !explicitTotal ? 'unit' : explicitTotal && !explicitUnit ? 'total' : declared?.scope;
    if ((scope === 'unit' && !single) || ((!scope || scope === 'unclear') && !same)) {
      return { question: 'Уточните: ' + formatMoney(reported.amountMinor) + ' за одно место или весь заказ?' };
    }
    const expected = scope === 'unit' ? items[0].unitMinor : amountMinor;
    const reference = { ...reported, expected, scope: scope === 'unit' ? 'unit' : 'total' };
    references.push(reference);
    if (expected !== reported.amountMinor) conflicts.push(reference);
  }
  return { conflicts, references };
}

function sameOffer(order, snapshot) {
  const previous = order.snapshot;
  return previous.catalogFingerprint === snapshot.catalogFingerprint &&
    previous.amountMinor === snapshot.amountMinor && JSON.stringify(previous.items) === JSON.stringify(snapshot.items) &&
    JSON.stringify(previous.conflicts.map(({ amountMinor, scope }) => [amountMinor, scope])) ===
      JSON.stringify(snapshot.conflicts.map(({ amountMinor, scope }) => [amountMinor, scope]));
}

const clarification = (text, intent = 'clarify', facts = []) =>
  ({ intent, action: 'clarify', reason: text, draft: text, facts });

export class Agent {
  constructor(store, payments, settings) {
    this.store = store;
    this.payments = payments;
    this.model = new LanguageModel(settings.model);
  }

  card(order, actor, offer = false) {
    const attempt = this.store.attempt(order.id, order.version);
    let status = attempt?.state === 'linked' ? attempt.provider_status : (attempt?.state || 'draft');
    if ((status === 'succeeded' && !attempt.completion) || attempt?.reason === 'verify_before_complete') status = 'verifying';
    const [label, next] = statusText[status];
    const { snapshot } = order;
    const names = snapshot.items.map(({ name, quantity }) => '«' + name + '» × ' + quantity).join(', ');
    const amount = formatMoney(snapshot.amountMinor);
    const base = names + ' на сумму ' + amount;
    let draft = '';
    if (status === 'succeeded') draft = 'Оплату получили. ' + base + '. Спасибо!';
    else if (status === 'pending' && attempt.url && !attempt.reason) draft = 'Вот ссылка на оплату. Сумма ' + amount + '.\n' + attempt.url;
    else if (status === 'pending') draft = 'Платёж пока ожидается. Я сообщу, когда получу подтверждение.';
    else if (status === 'canceled') draft = 'Предыдущий платёж отменён. Подскажите, прислать новую ссылку?';
    else if (status === 'draft' && snapshot.conflicts.length) {
      const offers = snapshot.conflicts.map((item) => formatMoney(item.amountMinor)).join(', ');
      draft = 'В переписке была цена ' + offers + '. По актуальному прайсу заказ стоит ' + amount + '. Подходит?';
    }
    return {
      id: order.id, number: ellipsis(order), version: order.version, updated: order.updated, snapshot, draft,
      label, status, next: (status === 'pending' || status === 'unknown') && !attempt.next_check
        ? 'Автопроверка завершена. Нажмите «Проверить статус».' : next,
      approval: offer && !attempt ? this.store.issueApproval(order, actor) : null,
      payment: attempt ? {
        operationId: attempt.id, id: attempt.provider_id, status: attempt.provider_status, checked: attempt.checked,
        url: status === 'pending' && !attempt.reason ? attempt.url : null, reason: attempt.reason,
        next: attempt.next_check, completion: attempt.completion
      } : null,
      journal: this.store.events(order.id)
    };
  }

  async analyze({ org, chat, actor, messages, targetId, orderId, separate, summaries }) {
    const catalog = await readCatalog(org);
    const orders = this.store.byContext(org.id, chat);
    const explicit = orderId ? this.store.scopedOrder(orderId, org.id, chat) : null;
    const current = separate ? null : (explicit || (orders.length === 1 ? orders[0] : null));
    const output = await this.model.extract({ catalog, messages, targetId, order: current, summaries });
    const { intent } = output;

    if (intent === 'handoff') return clarification('Передайте вопрос о возврате или списании администратору.', intent);
    if (intent === 'resend' || intent === 'status') {
      return this.handlePaymentIntent({ intent, current, orders, org, actor });
    }
    if (!['quote', 'purchase'].includes(intent)) return clarification('Уточните, какой тариф и действие имеет в виду покупатель.');

    const purchase = intent === 'purchase';
    if (purchase && !separate && !explicit && orders.length > 1) {
      return { intent, action: 'choose_order', reason: 'В диалоге несколько заказов. Выберите нужный или «Новый заказ».' };
    }
    let items = checkLines(output, catalog, messages, targetId, purchase);
    if (purchase && items?.length === 0 && current && output.useOrder) {
      items = current.snapshot.items.map(({ id, quantity }) => {
        const entry = catalog.byId.get(id);
        return entry && { ...entry, quantity, source: sourceFor(catalog, id) };
      }).filter(Boolean).map(({ aliases, ...entry }) => entry);
    }
    if (!items?.length) {
      return clarification(purchase ? 'Какой тариф и сколько мест вам оформить?' : 'Какой тариф вас интересует?', intent);
    }
    if (!purchase) {
      const draft = items.map((item) => '«' + item.name + '» — ' + formatMoney(item.unitMinor) + ' за место. ' +
        (item.available ? 'Есть места. ' : 'Свободных мест сейчас нет. ') + item.terms).join('\n');
      return { intent, action: 'quote', reason: 'Условия найдены в актуальном каталоге.', draft, facts: items };
    }
    if (items.some((item) => !item.available)) return clarification('На выбранный тариф сейчас нет мест. Уточните, какой тариф предложить.', intent, items);
    const amountMinor = items.reduce((sum, item) => sum + item.unitMinor * item.quantity, 0);
    if (amountMinor > 100_000_000) return clarification('Сумму заказа нужно согласовать с администратором.', intent, items);
    const prices = checkPrices(output, messages, items, amountMinor);
    if (prices.question) return clarification(prices.question, intent, items);
    const snapshot = { items, amountMinor, currency: 'RUB', catalogFingerprint: catalog.fingerprint,
      catalogVersion: catalog.version, conflicts: prices.conflicts, reported: prices.references };
    let order = current;
    const attempt = current && this.store.attempt(current.id, current.version);
    if (attempt && !this.store.canRevise(attempt)) {
      const match = sameOffer(current, snapshot);
      return {
        intent, action: match ? 'existing_order' : 'order_locked',
        reason: match ? 'У заказа уже есть платёж. Откройте его карточку.'
          : 'У заказа есть действующий платёж. Проверьте его или выберите «Новый заказ».',
        card: this.card(current, actor)
      };
    }
    if (!order || attempt || !sameOffer(order, snapshot)) {
      order = this.store.propose({
        org: org.id, chat, current, snapshot, requestKey: this.store.mac('message', targetId)
      });
    }
    this.store.journal(order.id, null, 'model', intent, null, snapshot.conflicts.length ? 'price_conflict' : null);
    return {
      intent, action: snapshot.conflicts.length ? 'price_conflict' : 'approve',
      reason: snapshot.conflicts.length ? 'В переписке указана другая цена. Согласуйте актуальную сумму с покупателем.'
        : 'Клиент готов оплатить. Сумма рассчитана по каталогу.',
      card: this.card(order, actor, true)
    };
  }

  async handlePaymentIntent({ intent, current, orders, org, actor }) {
    if (!current) {
      return {
        intent, action: orders.length ? 'choose_order' : 'clarify',
        reason: orders.length ? 'В диалоге несколько заказов. Выберите нужный и повторите разбор.'
          : 'В этом диалоге пока нет заказа. Сначала согласуйте тариф и количество.'
      };
    }
    this.store.journal(current.id, null, 'model', intent);
    await this.payments.verify(current, org);
    const card = this.card(current, actor);
    return {
      intent, action: intent === 'resend' && card.payment?.url ? 'reuse_link' : 'show_status',
      reason: intent === 'resend' && card.payment?.url ? 'Найдена ссылка на платёж этого заказа.' : card.label + '.',
      card
    };
  }
}
