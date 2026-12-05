const stageContext = new WeakMap();
const stopContact = /(?<!\p{L})(?:не\s+(?:пишите|звоните|связывайтесь)|не\s+(?:нужно|надо)\s+(?:мне\s+)?(?:писать|звонить)|отпишите\s+меня|уберите\s+меня\s+из\s+рассылки)(?!\p{L})/iu;
const decline = /^(?:(?:(?:нет|спасибо|благодарю)[,\s]+)*(?:мне\s+)?(?:не\s*интересно|не\s+заинтересован[аы]?|не\s+нужно)|нет[,\s]+спасибо|(?:я\s+)?отказываюсь)[\s.!…]*$/iu;
const bareNo = /^нет[\s.!…]*$/iu;
const offer = /предлага(?:ю|ем)|предложил[аи]?|предложени[ея]|интересн[оы] ли|вас заинтересует|вам подходит|рассмотрите|хотите\s+(?:оформить|узнать|попробовать)|могу\s+(?:подобрать|рассказать|отправить)/iu;
const bookingOffer = /(?:^|[\n.!?])\s*(?:(?:менеджер|сотрудник):\s*)?(?:(?:(?:могу|можно)\s+(?:ли\s+)?)?записать\s+вас|вас\s+записать)(?!\p{L})[^.!?\n]*[.!?]?\s*$/iu;
const startCommand = /^\/start(?:@[\w]+)?(?:\s+[^\r\n]*)?$/iu;
const coldOffer = /холодн[\p{L}]*\s+(?:предложени[\p{L}]*|сообщени[\p{L}]*|контакт[\p{L}]*|оффер[\p{L}]*|письм[\p{L}]*)/iu;
const coldIntent = /(?<!\p{L})(?:тест[\p{L}]*|проверь(?:те)?|покажи(?:те)?|сделай(?:те)?|напиши(?:те)?|пришли(?:те)?|скинь(?:те)?|подготовь(?:те)?|отправь(?:те)?|попробуй(?:те)?)(?!\p{L})/iu;
const order = /(?<!\p{L})(?:беру|бер[её]м|куплю|хочу купить|готов[аы]?\s+(?:оплатить|оформить|купить)|давайте оформим|оформляем|оформите(?:\s+мне)?\s+заказ|оформляйте|выставьте сч[её]т|(?:пришлите|продублируйте|повторите)\s+ссылку(?:\s+(?:на|для)\s+оплат[уы]|(?=[\s,.!?]*$))|проверьте (?:оплату|плат[её]ж)|прошла ли оплата)(?!\p{L})/iu;
const conditional = /(?<!\p{L})(?:если|при условии|при наличии|в случае|только при)(?!\p{L})/iu;
const notOrdering = /(?<!\p{L})не\s+(?:готов[аы]?|хочу|буду|смогу)\s+(?:покупать|купить|оформлять|оформить|оплачивать|оплатить)(?!\p{L})/iu;

const questions = {
  coverage: { label: 'Покрытие', pattern: /покры(?:тие|тия|тии|вает(?:е|ся)?|вают(?:ся)?)|что\s+(?:не\s+)?(?:входит|включено)|входит\s+ли|какие\s+(?:риски|страховые случаи)|включа(?:ет|ют)|включено\s+ли|(?<!\p{L})(?:возмещени[еяию]|компенсаци[яию])(?!\p{L})/giu },
  term: { label: 'Срок', pattern: /(?<!\p{L})(?:срок[аи]?|длится|длительность|продолжительность|как долго|сколько\s+(?:действует|занимает|минут|часов|дней|недель|месяцев|лет)|до какого числа)(?!\p{L})/giu },
  exclusions: { label: 'Исключения', pattern: /исключ(?:ени[\p{L}]*|[её]н[аыо])|ограничени[\p{L}]*|не\s+(?:входит|включено|покрыва(?:ет(?:е|ся)?|ются)|распространяется|относится)|когда\s+(?:не плат|нет\s+(?:выплат|возмещени[яеи]|компенсаци[ияи]))/giu },
  price: { label: 'Цена', pattern: /(?<!\p{L})(?:цен[аыуеой]|стоимост[ьи]|стоит|сколько\s+(?:платить|плат[её]ж)|подешевле|ка(?:кой|кая)\s+(?:взнос|премия))(?!\p{L})/giu }
};

function stem(word) {
  return word.toLocaleLowerCase('ru').replace(/ё/gu, 'е')
    .replace(/(?:иями|ями|ами|ыми|ими|ого|его|ому|ему|ой|ей|ом|ем|ые|ая|яя|ое|ией|[аяуюыеиь])$/u, '').slice(0, 7);
}

const generic = new Set((
  'здравствуйте привет добрый день вечер спасибо благодарю пожалуйста скажите подскажите расскажите ' +
  'можно можете хочу хотелось интересует интересна интересно интересный вопрос покупатель менеджер переписка ' +
  'сколько какой какая какие какова когда сколько-то будет будет-ли что чего это оно она они него нее неё ' +
  'про для при наши ваш наши ваша могу вариант разница есть покупка хочу берём оформить купить ' +
  'стоит стоимость цена рубль рубля рублей руб минут минуты минуту секунда секунд час часов неделя недель ' +
  'месяц месяцев год года лет дни дней день длится действует срок длительность продолжительность ' +
  'вводное вводный пробное первый занятие занятия урок уроки курс курсы услуга продукт услуга тариф пакет полис ' +
  'условия условие формат расписание компания мастер мастерский страхование страховка страховой риски риск ' +
  'покрытие покрытием покрывает покрывают входит включено включены исключения исключение распространяется возмещение компенсация ' +
  'описание расскажите предлагает предлагаем хотите предложение расскажу программу программа оформляем ' +
  'нет да если хотя иначе пока тогда сейчас выясню уточню уточни уточните уточнить узнаю посмотрю конечно давайте хорошо ' +
  'меня тебе мною нами вообще действует охватывает включает включают список перечень ' +
  'один одна одно одну одного одной два две двух три трех четыре четырех несколько ' +
  'прайс каталог документ инфо учебный справочник данные файл'
).split(/\s+/u).map(stem));

const categoryPattern = /заняти[еяия]|урок[а-я]*|курс[а-я]*|страхов[а-я]*|полис[а-я]*|тариф[а-я]*|пакет[а-я]*|программ[а-я]*|услуг[а-я]*/iu;
const topicLabel = /(?:заняти[еяию]|урок(?:а|е)?|курс(?:а|е)?|тариф(?:а|е)?|пакет(?:а|е)?|полис(?:а|е|у)?|программ[аеыу]|страховани[еяю])\s+(?:(?:по|для|от|на)\s+)?(?![«“"])([\p{L}\p{N}-]+)/giu;
const freshTopic = /(?:^|\s)(?:по|для)\s+(\p{L}{4,})(?=\s+(?:сколько|каков[ао]?|какой|какая|какие))|(?:цен[ауы]|стоимост[ьи]|срок(?: действия)?)\s+(?:по|для)\s+(\p{L}{4,})/iu;
const questionBreak = /[.,!?;\n]+|\s+(?:и|а|но)\s+(?=(?:сколько|како[йяе]|какая|какие|каков[ао]?|как долго|до какого|что|когда|цен[ауы]|стоимост[ьи]|срок[аи]?)(?!\p{L}))/iu;
const vagueGeneral = new Set((
  'подходит подойдёт подходить подойдет подойдёт ли подходит подходящий сомневаюсь неуверен уверен уверена ' +
  'сможет смогу можем надо нужно нужен нужна нужна необходим возможно удобно получается получится подумаю думать ' +
  'дорого дороговато дорогое бюджет выгодно невыгодно куплю оплатить оплачивать оформите согласны ' +
  'уже вообще пока просто слишком очень всё этот эта этой этом такая такие туда тоже никто другой другая ' +
  'брать беру берём оформим заказ договориться подрядчик подрядчики партнёр поставщик поставщиком ' +
  'работаем работаю готов готова другому другим доверяю нашими спасибо'
).split(/\s+/u).map(stem));
const relatedTopics = [
  ['возраст', /(?<!\p{L})(?:возраст\p{L}*|дет(?:и|ей|ям|ях|ьми|ск\p{L}*)|реб[её]н(?:ок|к\p{L}*)|школьник\p{L}*|подрост\p{L}*)(?!\p{L})|(?<!\p{L})(?:от|с)\s+\d{1,2}\s+(?:лет|год(?:а)?)(?!\p{L})/iu],
  ['дистанционно', /(?<!\p{L})(?:онлайн|дистанционн\p{L}*|удал[её]нно)(?!\p{L})/iu],
  ['новичок', /(?<!\p{L})(?:нович\p{L}*|начинающ\p{L}*|без\s+(?:предварительн\p{L}*\s+)?опыта)(?!\p{L})/iu],
  ['рассрочка', /(?<!\p{L})(?:рассрочк\p{L}*|(?:оплат\p{L}*|плат\p{L}*|заплат\p{L}*)\s+частями)(?!\p{L})/iu]
];

function terms(text) {
  return new Set((text.match(/\p{L}{3,}/gu) || []).map(stem).filter((word) => word.length >= 2 && !generic.has(word)));
}

function products(text) {
  const found = new Set();
  for (const match of text.matchAll(/[«“"]([^»”"\r\n]{2,46})[»”"]/gu)) {
    for (const word of terms(match[1])) found.add(word);
  }
  for (const [, title] of text.matchAll(topicLabel)) {
    for (const word of terms(title)) {
      if (!vagueGeneral.has(word) &&
          !/^(?:включ|покры|работ|оплат|действ|предлаг|исключ|состав|приним|провод|проход|доступ|рассчит|предназ)/u.test(word)) found.add(word);
    }
  }
  for (const word of text.matchAll(/(?<!\p{L})(?:ОСАГО|КАСКО|ДМС|ОМС|VIP)(?!\p{L})/giu)) {
    found.add(stem(word[0]));
  }
  return found;
}

function scopeOf(buyer, earlier) {
  const recent = terms(buyer);
  let chosen = recent;
  let target = products(buyer);
  const mentioned = freshTopic.exec(buyer);
  if (!target.size && mentioned) target = terms(mentioned[1] || mentioned[2]);
  if (!target.size) {
    for (const text of earlier) {
      const previous = products(text);
      if (previous.size) {
        target = previous;
        break;
      }
      if (!recent.size && !chosen.size) chosen = terms(text);
    }
  }
  const covered = buyer.split(questionBreak).find((part) => part.match(questions.coverage.pattern));
  const explicitRisk = covered?.match(/(?:возмещени[еяию]|компенсаци[яию])[^.!?]*?\s(?:за|при|в\s+случае)\s+(\p{L}{3,})/iu)?.[1];
  const riskTerms = terms(explicitRisk || '');
  const coveredTopic = riskTerms.size ? riskTerms : terms(covered || '');
  for (const word of target) coveredTopic.delete(word);
  return { target, focus: chosen, category: categoryOf(buyer), coveredTopic };
}

function categoryOf(text) {
  const name = text.match(categoryPattern)?.[0];
  if (!name) return '';
  if (/^(?:полис|страхов)/iu.test(name)) return 'insurance';
  if (/^(?:заняти|урок|курс)/iu.test(name)) return 'lesson';
  return stem(name);
}

function requestedFields(buyer) {
  const found = [];
  for (const [id, { label, pattern }] of Object.entries(questions)) {
    const match = [...buyer.matchAll(pattern)].find(({ index }) => {
      if (id !== 'coverage') return true;
      const left = buyer.slice(Math.max(0, index - 30), index);
      return !/(?<!\p{L})(?:не|нет)\s*(?:(?:входит|включено|распространяется)\s+(?:в|на)\s+)?$/iu.test(left)
        && !/^что\s+не/iu.test(buyer.slice(index));
    });
    if (match) found.push({ id, label, index: match.index });
  }
  return found.sort((first, second) => first.index - second.index).map(({ id, label }) => ({ id, label }));
}

export function salesDialogue({ messages = [], summaries = [] }) {
  const index = messages.findLastIndex(({ role, text }) => role === 'buyer' && text.trim());
  const buyer = index < 0 ? '' : messages[index].text.trim();
  const earlier = messages.slice(0, index).reverse().map(({ text }) => text).concat([...summaries].reverse());
  const last = messages.findLast(({ text }) => text.trim());
  const priorStaff = messages.slice(0, index).findLast(({ role }) => role === 'staff')?.text ||
    summaries.findLast((summary) => /менеджер|сотрудник/iu.test(summary)) || '';
  const refusedOffer = bareNo.test(buyer) && (offer.test(priorStaff) || bookingOffer.test(priorStaff));
  let stage;
  if (buyer && (stopContact.test(buyer) || decline.test(buyer) || refusedOffer)) stage = 'closed';
  else if (last?.role === 'staff' || (!buyer && summaries.length)) stage = 'waiting';
  else if (!buyer || startCommand.test(buyer) || (coldOffer.test(buyer) && coldIntent.test(buyer))) stage = 'cold';
  else if (buyer.split(/[.!?;\n]+/u).some((part) => order.test(part) && !conditional.test(part) && !notOrdering.test(part))) stage = 'hot';
  else stage = 'warm';
  const result = { stage, buyer, fields: ['warm', 'hot'].includes(stage) ? requestedFields(buyer) : [] };
  stageContext.set(result, scopeOf(buyer, earlier));
  return result;
}

const exclusion = /исключ(?:ени|а(?:ют|ет)ся|[её]н[аыо])|ограничени[ея]|не\s+(?:покрыва(?:[её]т(?:е|ся)?|ются)|распространяется|вход[яи]т|включен[оы]|подлежит\s+(?:страховани|возмещени)|выплачивается|относится)/iu;
const inclusion = /покрыва(?:ет(?:е|ся)?|ют(?:ся)?)|включа(?:ет|ют)|включен[оыа]|вход[яи]т|страхует|застрахован[оы]?|страхов[\p{L}]*\s+случа[\p{L}]*|покрытие\s*(?:для\s+[«][^»]+[»]\s*)?[:—]/iu;
const duration = /\d+(?:[,.]\d+)?\s*(?:(?:рабочих|календарных)\s+)?(?:секунд[уы]?|минут[уы]?|час[\p{L}]*|д(?:ень|ней|ня)|недел[\p{L}]*|месяц[\p{L}]*|год[\p{L}]*|лет)|бессрочно|до\s+\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?/iu;
const durationColumn = /\((?:секунд[\p{L}]*|минут[\p{L}]*|час[\p{L}]*|дни|дней|недел[\p{L}]*|месяц[\p{L}]*|год[\p{L}]*|лет)\)\s*[—:]\s*\d/iu;
const expiry = /срок(?:\s+действия)?|длится|длительност|продолжительност|действует|период|занимает/iu;
const unrelatedTime = /(?:возврат|доставк|оплат|перечисл|выплат|подач|рассмотрени[ея]\s+заявл)/iu;
const price = /стоимост|стоит|(?<!\p{L})цен[аыуеой](?!\p{L})|страхов[\p{L}]*\s+преми[\p{L}]*|взнос/iu;
const amount = /\d[\d\s.,]*\s*(?:₽|руб(?:\.|лей|ля|ль)?(?!\p{L})|р\.|€|\$|eur|usd|тг|тенге)|(?:₽|€|\$)\s*\d|бесплатн[оаяые]|оплата\s+не\s+требуется/iu;
const priceColumn = /\((?:₽|руб\.?|рублей|евро|eur|usd|тенге|тг)\)\s*[—:]\s*\d/iu;
const payout = /страховая сумма|лимит|компенсаци[яию]|выплат[аыуе]/iu;

function supportsField(id, text) {
  if (id === 'coverage') return inclusion.test(text) && !exclusion.test(text);
  if (id === 'exclusions') return exclusion.test(text);
  if (id === 'term') return (duration.test(text) || durationColumn.test(text)) && expiry.test(text) &&
    (!unrelatedTime.test(text) || /срок действия|длится|продолжительност/iu.test(text)) && !exclusion.test(text);
  if (id === 'price') return (amount.test(text) || priceColumn.test(text)) &&
    (price.test(text) || (!payout.test(text) && !inclusion.test(text) && !exclusion.test(text)));
  return false;
}

function common(first, second) {
  return [...first].filter((word) => second.has(word)).length;
}

function ranked(dialogue, id, candidates) {
  const { target, focus, category, coveredTopic } = stageContext.get(dialogue) || scopeOf(dialogue.buyer, []);
  const valid = [];
  for (const candidate of candidates) {
    const { quote, text, context } = candidate;
    if (typeof quote !== 'string' || typeof text !== 'string' || !supportsField(id, text || quote)) continue;
    const quoteProducts = products(quote);
    const ownTerms = terms(quote);
    const joined = text + ' ' + (context || '');
    const joinedTerms = terms(joined);
    if (target.size) {
      if (quoteProducts.size && common(target, quoteProducts) < target.size) continue;
      if (common(target, joinedTerms) < target.size) continue;
    } else if (focus.size) {
      if (quoteProducts.size ? !common(focus, quoteProducts) : !common(focus, joinedTerms)) continue;
    }
    if (id === 'coverage' && coveredTopic.size && !common(coveredTopic, ownTerms)) continue;
    const named = quoteProducts.size ? quoteProducts : products(text);
    const candidateTopic = named.size ? named : terms((context || '').replace(/\.\w{2,5}$/u, ''));
    const categoryMatch = category ? categoryOf(joined) === category : !candidateTopic.size;
    const score = common(target, ownTerms) * 8 + common(target, joinedTerms) * 3 +
      common(focus, ownTerms) * 4 + common(focus, joinedTerms) + Number(categoryMatch);
    valid.push({ candidate, score, candidateTopic, categoryMatch });
  }
  if (!target.size && !focus.size && valid.length > 1) {
    const productsSeen = new Set(valid.map(({ candidateTopic }) => [...candidateTopic].sort().join(' ')).filter(Boolean));
    if (productsSeen.size > 1) return [];
  }
  return valid.filter(({ categoryMatch }) => target.size || focus.size || categoryMatch).sort((a, b) => b.score - a.score);
}

function generalTopics(text) {
  const topics = terms(text);
  for (const word of vagueGeneral) topics.delete(word);
  for (const [topic, pattern] of relatedTopics) {
    if (pattern.test(text)) topics.add(topic);
  }
  return topics;
}

function generalFacts(dialogue, candidates) {
  const { target } = stageContext.get(dialogue) || scopeOf(dialogue.buyer, []);
  const question = generalTopics(dialogue.buyer);
  for (const word of target) question.delete(word);
  if (!question.size) return [];

  const matches = [];
  for (const candidate of candidates) {
    const { quote, text, context } = candidate;
    if (typeof quote !== 'string' || typeof text !== 'string') continue;
    const score = common(question, generalTopics(quote));
    if (!score) continue;
    const named = products(text);
    const subject = named.size ? named : terms((context || '').replace(/\.\w{2,5}$/u, ''));
    const productMatches = common(target, terms(text + ' ' + (context || '')));
    if (target.size && (productMatches < target.size || (named.size &&
        (named.size !== target.size || common(target, named) < target.size)))) continue;
    matches.push({ candidate, score, subject });
  }
  if (!target.size) {
    const subjects = new Set(matches.map(({ subject }) => [...subject].sort().join(' ')).filter(Boolean));
    if (subjects.size > 1) return [];
  }

  matches.sort((first, second) => second.score - first.score);
  const distinct = new Map();
  for (const { candidate } of matches) {
    if (!distinct.has(candidate.quote)) distinct.set(candidate.quote, candidate);
    if (distinct.size === 3) break;
  }
  return [...distinct.values()];
}

export function selectSalesFacts(dialogue, candidates) {
  if (!dialogue.fields.length) return ['warm', 'hot'].includes(dialogue.stage) ? generalFacts(dialogue, candidates) : [];
  const facts = [];
  const used = new Set();
  for (const { id } of dialogue.fields) {
    const match = ranked(dialogue, id, candidates).find(({ candidate }) => !used.has(candidate.sourceIndex + ':' + candidate.quote));
    if (!match) continue;
    const { candidate } = match;
    used.add(candidate.sourceIndex + ':' + candidate.quote);
    facts.push({ ...candidate, field: id });
  }
  return facts;
}
