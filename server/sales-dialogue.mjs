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
const notOrdering = /(?<!\p{L})не\s+(?:(?:готов[аы]?|хочу|буду|смогу)\s+(?:покупать|купить|оформлять|оформить|оплачивать|оплатить)|давай(?:те)?\s+оплат(?:у|им|ить))(?!\p{L})/iu;
const repeatedLink = /^\s*(?:(?:а|и)\s+)?(?:скиньте|пришлите|отправьте|дайте|продублируйте|повторите)\s+(?:ещ[её]\s+раз\s+)?ссылку(?:\s+ещ[её]\s+раз)?(?:[,\s]+пожалуйста)?[\s.!?…]*$/iu;
const priorPaymentLink = /ссылк\p{L}*\s+(?:на|для)\s+оплат\p{L}*|оплат(?:ите|ить)\s+по\s+ссылке|https:\/\/(?:yookassa\.ru|yoomoney\.ru)\/checkout\b/iu;
const emptyReply = /^(?:\[(?:Фото|Видео|Видеосообщение|Стикер|Голосовое сообщение|Аудио|Файл|Вложение)\]|(?:ок(?:ей)?|okay|ok|понятно|ясно|спасибо)[\s\p{P}\p{S}\p{M}\u200d]*)$/iu;
export const asksToPay = /(?<![\p{L}\p{N}])давай(?:те)?\s+оплат(?:у|им|ить)(?![\p{L}\p{N}])/iu;

export function buyerRequest(messages, index) {
  const text = messages[index]?.text.trim() || '';
  const replacement = text.match(/^\*?([а-яё]{3,30})\*?$/iu)?.[1];
  const previous = messages[index - 1];
  if (!replacement || !text.includes('*') || previous?.role !== 'buyer') return text;
  const original = previous.text.match(/\p{L}+(?=[\s.!?…]*$)/u);
  if (!original?.index) return text;
  const letters = (word) => [...word.toLowerCase()].sort().join('');
  if (letters(original[0]) !== letters(replacement)) return text;
  return previous.text.slice(0, original.index) + replacement + previous.text.slice(original.index + original[0].length);
}

const questions = {
  product: { label: 'Что за продукт', pattern: /(?<!\p{L})(?:что\s+(?:(?:это\s+)?за|такое)\s+(?:так(?:ая|ой|ое)\s+)?(?:страхов\p{L}*|полис\p{L}*|курс\p{L}*|услуг\p{L}*|тариф\p{L}*|программ\p{L}*)|кака[яю]\s+(?:именно\s+)?страховк[ау]|какой\s+(?:именно\s+)?полис)(?!\p{L})/giu },
  options: { label: 'Варианты', pattern: /(?<!\p{L})(?:какие\s+(?:(?:ещ[её]|есть|у вас)\s+)*(?:вариант\p{L}*|виды|страховки|полисы|тарифы|услуги|курсы)|что\s+(?:(?:ещ[её]|можете)\s+)*предлагаете|из чего (?:можно )?выбрать)(?!\p{L})/giu },
  audience: { label: 'Кому подходит', pattern: /(?<!\p{L})(?:для\s+кого|кому\s+(?:подходит|подойд[её]т|доступ\p{L}*)|кто\s+может\s+(?:участвовать|купить|оформить|записаться)|(?:с|до)\s+какого\s+возраста|возрастн\p{L}*\s+(?:лимит|ограничени\p{L}*))(?!\p{L})/giu },
  coverage: { label: 'Покрытие', pattern: /покры(?:тие|тия|тии|вает(?:е|ся)?|вают(?:ся)?)|что\s+(?:не\s+)?(?:входит|включено)|входит\s+ли|какие\s+(?:риски|страховые случаи)|включа(?:ет|ют)|включено\s+ли|(?<!\p{L})(?:возмещени[еяию]|компенсаци[яию])(?!\p{L})/giu },
  term: { label: 'Срок', pattern: /(?<!\p{L})(?:срок[аи]?|длится|длительность|продолжительность|как долго|сколько\s+(?:действует|занимает|минут|часов|дней|недель|месяцев|лет)|до какого числа)(?!\p{L})/giu },
  exclusions: { label: 'Исключения', pattern: /исключ(?:ени[\p{L}]*|[её]н[аыо])|ограничени[\p{L}]*|не\s+(?:входит|включено|покрыва(?:ет(?:е|ся)?|ются)|распространяется|относится)|когда\s+(?:не плат|нет\s+(?:выплат|возмещени[яеи]|компенсаци[ияи]))/giu },
  price: { label: 'Цена', pattern: /(?<!\p{L})(?:цен[аыуеой]|стоимост[ьи]|стоит|сколько\s+(?:платить|плат[её]ж|с меня|за\s+(?:полис|страховк[уа]|курс|занятие|урок))|поч[её]м|во сколько обойд[её]тся|подешевле|ка(?:кой|кая)\s+(?:взнос|премия))(?!\p{L})/giu }
};

function stem(word) {
  return word.toLocaleLowerCase('ru').replace(/ё/gu, 'е')
    .replace(/(?:иями|ями|ами|ыми|ими|ого|его|ому|ему|ой|ей|ом|ем|ые|ая|яя|ое|ией|[аяуюыеиь])$/u, '').slice(0, 7);
}

const generic = new Set((
  'здравствуйте привет добрый день вечер спасибо благодарю пожалуйста скажите подскажите расскажите ' +
  'можно можете хочу хотелось интересует интересна интересно интересный вопрос покупатель менеджер переписка ' +
  'сколько какой какая какие какова когда сколько-то будет будет-ли что чего кого кому кем кто это такое такой такая оно она они него нее неё ' +
  'про для при наши ваш наши ваша могу вам вас вариант варианты разница есть покупка хочу берём оформить купить ' +
  'стоит стоимость цена рубль рубля рублей руб минут минуты минуту секунда секунд час часов неделя недель ' +
  'месяц месяцев год года лет дни дней день длится действует срок длительность продолжительность ' +
  'вводное вводный пробное первый занятие занятия урок уроки курс курсы услуга продукт услуга тариф пакет полис ' +
  'условия условие формат расписание компания мастер мастерский страхование страховка страховой риски риск ' +
  'покрытие покрытием покрывает покрывают покрывается покрываются входит включено включены исключения исключение распространяется возмещение компенсация ' +
  'описание расскажите предлагает предлагаем хотите предложение расскажу программу программа оформляем ' +
  'нет да если хотя иначе пока тогда сейчас выясню уточню уточни уточните уточнить узнаю посмотрю конечно давайте хорошо ' +
  'меня тебе мною нами вообще действует охватывает включает включают список перечень ' +
  'один одна одно одну одного одной два две двух три трех четыре четырех несколько ' +
  'прайс каталог документ инфо учебный справочник данные файл'
).split(/\s+/u).map(stem));

const categoryPattern = /(?<!\p{L})(?:заняти[еяиюй]|урок[а-я]*|курс[а-я]*|страхов[а-я]*|полис[а-я]*|тариф[а-я]*|пакет[а-я]*|программ[а-я]*|услуг[а-я]*)(?!\p{L})/giu;
const topicLabel = /(?:заняти[еяию]|урок(?:а|е)?|курс(?:а|е)?|тариф(?:а|е)?|пакет(?:а|е)?|полис(?:а|е|у)?|программ[аеыу]|страховк[ауеи]|страховани[еяю])\s+(?:(?:по|для|от|на)\s+)?(?![«“"])([\p{L}\p{N}-]+)/giu;
const freshTopic = /(?:^|\s)(?:по|для)\s+(\p{L}{4,})(?=\s+(?:сколько|каков[ао]?|какой|какая|какие))|(?:цен[ауы]|стоимост[ьи]|срок(?: действия)?)\s+(?:по|для)\s+(\p{L}{4,})/iu;
const questionStart = /(?:сколько|како[йяе]|какая|какие|каков[ао]?|как долго|до какого|что|когда|для кого|кому|кто|цен[ауы]|стоимост[ьи]|срок[аи]?)(?!\p{L})/iu.source;
const questionBreak = new RegExp(String.raw`[.,!?;\n]+|\s+(?:и|а|но)\s+(?=${questionStart})`, 'iu');
const coverageListEnd = new RegExp(String.raw`[.!?;\n]|\s+(?:но|зато)\s+|(?:,\s*(?:(?:и|а)\s+)?|\s+(?:и|а)\s+)(?=${questionStart})`, 'iu');
const coverageVerb = /(?<!\p{L})(?:покрыва(?:ет(?:ся)?|ют(?:ся)?)|включа(?:ет|ют)|вход(?:ит|ят)|страху(?:ет|ют))(?!\p{L})/iu;
const compensationRisk = /(?:возмещени[еяию]|компенсаци[яию])[^.!?]*?\s(?:за|при|в\s+случае)\s+(\p{L}{3,})/iu;
const coverageRestriction = /(?<!\p{L})(?:кроме|за\s+исключением|(?:но|а)\s+не|не\s+(?:страху(?:ет|ют)|возмеща(?:ет|ют)|компенсиру(?:ет|ют)))(?!\p{L})/iu;
const negativeRisk = /^\s*не\s+|(?<!\p{L})не\s+(?:является|считается)\s+страхов\p{L}*\s+случа\p{L}*/iu;
const riskSeparator = /,\s*(?:(?:и|или|а также)\s+)?|\s+(?:и|или|а также)\s+/iu;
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
          !/^(?:включ|покры|работ|оплат|действ|предлаг|исключ|состав|приним|провод|проход|доступ|рассчит|предназ|занят)/u.test(word)) found.add(word);
    }
  }
  for (const word of text.matchAll(/(?<!\p{L})(?:ОСАГО|КАСКО|ДМС|ОМС|VIP)(?!\p{L})/giu)) {
    found.add(stem(word[0]));
  }
  return found;
}

const buyerChoice = /(?<!\p{L})(?:выбира(?:ю|ем|ет|ют)|выбрал[аи]?|беру|бер[её]м|возьм(?:у|[её]м)|(?:хочу|хотим)\s+(?:выбрать|взять|купить)|(?:мне|нам)\s+подходит)(?!\p{L})/iu;
const summaryBuyer = /(?:^|[.!?;\n])\s*(?:покупатель|клиент)(?:\s*:\s*|\s+)([^.!?;\n]+\??)/giu;

export function buyerProductChoice({ messages = [], summaries = [] }, category = '') {
  const choices = [
    ...messages.filter(({ role }) => role === 'buyer').map(({ text }) => text).reverse(),
    ...summaries.toReversed().flatMap((summary) => [...summary.matchAll(summaryBuyer)].reverse().map(([, text]) => text))
  ];
  for (const text of choices) {
    for (const clause of (text.match(/[^.!?;\n]+\??/gu) || []).reverse()) {
      const choice = buyerChoice.exec(clause);
      if (!choice || clause.endsWith('?') || conditional.test(clause) ||
          /(?<!\p{L})не\s*$/iu.test(clause.slice(0, choice.index)) ||
          /^\s+не(?!\p{L})/iu.test(clause.slice(choice.index + choice[0].length)) ||
          /(?<!\p{L})(?:между|или)(?!\p{L})/iu.test(clause)) continue;
      const productCategory = categoryOf(clause);
      if (category && productCategory && category !== productCategory) continue;
      const target = products(clause);
      if (target.size) return { text: clause.trim(), target, category: productCategory };
    }
  }
}

function scopeOf(buyer, earlier, prior = {}) {
  const recent = terms(buyer);
  const buyerCategory = categoryOf(buyer);
  let chosen = recent;
  const namedProduct = products(buyer);
  let target = namedProduct;
  const mentioned = freshTopic.exec(buyer);
  if (!target.size && mentioned) target = terms(mentioned[1] || mentioned[2]);
  const selection = target.size ? undefined : buyerProductChoice(prior, buyerCategory);
  const category = buyerCategory || selection?.category || earlier.map(categoryOf).find(Boolean) || '';
  if (selection) target = selection.target;
  if (!target.size) {
    for (const text of earlier) {
      const previousCategory = categoryOf(text);
      if (category && previousCategory && category !== previousCategory) continue;
      const previous = products(text);
      if (previous.size) {
        target = previous;
        break;
      }
      if (!recent.size && !chosen.size) chosen = terms(text);
    }
  }
  const covered = buyer.split(questionBreak).find((part) => part.match(questions.coverage.pattern));
  const explicitRisk = covered?.match(compensationRisk)?.[1];
  const riskTerms = terms(explicitRisk || '');
  const coveredTopic = riskTerms.size ? riskTerms : terms(covered || '');
  for (const word of target) coveredTopic.delete(word);
  return { target, namedProduct, focus: chosen, category, coveredTopic, selection };
}

function categoryOf(text) {
  const names = text.match(categoryPattern) || [];
  const specific = names.find((name) => /^(?:полис|страхов|заняти|урок|курс)/iu.test(name));
  if (specific) return /^(?:полис|страхов)/iu.test(specific) ? 'insurance' : 'lesson';
  return names.length ? stem(names[0]) : '';
}

function listedCoverageRisks(question, { category, target }) {
  if (category !== 'insurance') return [];
  const clause = question.split(coverageListEnd, 1)[0];
  const compensation = compensationRisk.exec(clause);
  const verb = coverageVerb.exec(clause);
  if (!compensation && !verb) return [];
  const start = compensation && (!verb || compensation.index < verb.index)
    ? compensation.index + compensation[0].length - compensation[1].length
    : verb.index + verb[0].length;
  const list = clause.slice(start).trim().replace(/^(?:ли\s+|:\s*)/iu, '');
  if (conditional.test(list) || coverageRestriction.test(list)) return [];
  const distinct = new Map();
  for (const item of list.split(riskSeparator)) {
    const risk = item.trim().replace(/\s+/gu, ' ');
    if (!/^[\p{L}][\p{L} -]{0,69}$/u.test(risk) || negativeRisk.test(risk)) return [];
    const keywords = [...terms(risk)].filter((word) => !target.has(word));
    if (keywords.length) distinct.set(keywords.sort().join(' '), risk);
  }
  return distinct.size > 1 ? [...distinct.values()] : [];
}

function requestedFields(buyer, scope) {
  const found = [];
  for (const [id, { label, pattern }] of Object.entries(questions)) {
    const match = [...buyer.matchAll(pattern)].find(({ index }) => {
      if (id !== 'coverage') return true;
      const left = buyer.slice(Math.max(0, index - 30), index);
      return !/(?<!\p{L})(?:не|нет)\s*(?:(?:входит|включено|распространяется)\s+(?:в|на)\s+)?$/iu.test(left)
        && !/^что\s+не/iu.test(buyer.slice(index));
    });
    if (match) found.push({ id, label: id === 'product' && scope.category === 'insurance' ? 'Что за страховка' : label,
      index: match.index });
  }
  if (!found.length && (scope.target.size || scope.category) && /^(?:(?:а|и|ну)\s+)?сколько[\s?.!…]*$/iu.test(buyer)) {
    found.push({ id: 'price', label: questions.price.label, index: 0 });
  }
  if (!found.length && (scope.target.size || scope.category) && /^(?:а\s+)?что\s+это(?:\s+такое)?[\s?.!…]*$/iu.test(buyer)) {
    found.push({ id: 'product', label: scope.category === 'insurance' ? 'Что за страховка' : questions.product.label, index: 0 });
  }
  return found.sort((first, second) => first.index - second.index).flatMap(({ id, label, index }) => {
    const risks = id === 'coverage' ? listedCoverageRisks(buyer.slice(index), scope) : [];
    return risks.length ? risks.map((risk) => ({ id, label: label + ' · ' + risk, risk })) : [{ id, label }];
  });
}

export function salesDialogue({ messages = [], summaries = [] }) {
  const substantive = ({ text }) => /[\p{L}\p{N}]/u.test(text) && !emptyReply.test(text.trim());
  const index = messages.findLastIndex((message) => message.role === 'buyer' && substantive(message));
  const buyer = buyerRequest(messages, index);
  const priorMessages = messages.slice(0, index);
  const earlier = priorMessages.toReversed().map(({ text }) => text).concat(summaries.toReversed());
  const last = messages.findLast(substantive);
  const priorStaff = priorMessages.findLast(({ role }) => role === 'staff')?.text ||
    summaries.findLast((summary) => /менеджер|сотрудник/iu.test(summary)) || '';
  const paymentFollowup = repeatedLink.test(buyer) && priorPaymentLink.test(priorStaff);
  const refusedOffer = bareNo.test(buyer) && (offer.test(priorStaff) || bookingOffer.test(priorStaff));
  let stage;
  if (buyer && (stopContact.test(buyer) || decline.test(buyer) || refusedOffer)) stage = 'closed';
  else if (last?.role === 'staff' || (!buyer && (summaries.length || messages.length))) stage = 'waiting';
  else if (!buyer || startCommand.test(buyer) || (coldOffer.test(buyer) && coldIntent.test(buyer))) stage = 'cold';
  else if (paymentFollowup || buyer.split(/[.!?;\n]+/u).some((part) =>
    (order.test(part) || asksToPay.test(part)) && !conditional.test(part) && !notOrdering.test(part))) stage = 'hot';
  else stage = 'warm';
  const scope = scopeOf(buyer, earlier, { messages: priorMessages, summaries });
  scope.previousBuyer = priorMessages.findLast((message) => message.role === 'buyer' && substantive(message))?.text || '';
  const result = { stage, buyer, fields: ['warm', 'hot'].includes(stage) ? requestedFields(buyer, scope) : [], paymentFollowup };
  stageContext.set(result, scope);
  return result;
}

export function salesProductSelection(dialogue) {
  return stageContext.get(dialogue)?.selection;
}

export function salesFactTarget(dialogue) {
  return stageContext.get(dialogue)?.target;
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
const purpose = /(?<!\p{L})(?:защища(?:ет|ют)|предназначен[аоы]?|предусматрива(?:ет|ют)|(?:это|—)\s+(?:страховани\p{L}*|(?:страховой\s+)?полис|курс|услуга))(?!\p{L})/iu;
const audienceFact = /(?<!\p{L})(?:(?:подходит|подойд[её]т|предназначена?|рассчитан[аы]?|доступна?)\s+\p{L}{3,}|для кого|кому подходит|участник\p{L}*\s+в возрасте|может\s+оформить|могут\s+(?:оформить|посещать|участвовать|записаться)|(?:от|с)\s+\d{1,2}\s+(?:лет|год(?:а)?))(?!\p{L})/iu;
const optionsFact = /(?<!\p{L})(?:предлагаем|можно\s+выбрать|в\s+каталоге\s+есть|доступны)\s+(?:\p{L}+\s+){0,4}[«“"]/iu;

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

function matchesProduct(target, named, evidence) {
  return common(target, evidence) === target.size &&
    (!named.size || (named.size === target.size && common(target, named) === target.size));
}

export function factsForSalesProduct(target, facts) {
  return facts.filter(({ quote, text, context, product }) =>
    matchesProduct(target, product ? terms(product) : products(quote), terms(text + ' ' + (context || ''))));
}

function categoryOfFact(candidate) {
  return [candidate.category, candidate.product, candidate.text, candidate.section, candidate.context, candidate.sourceName]
    .map((text) => categoryOf(text || '')).find(Boolean) || '';
}

function supportsRisk({ text, quote, kind, value }, required) {
  const marker = coverageVerb.exec(text);
  const included = kind === 'coverage' && typeof value === 'string' ? value
    : marker ? text.slice(marker.index + marker[0].length) : quote;
  return included.split(coverageRestriction, 1)[0].split(riskSeparator).some((item) =>
    !negativeRisk.test(item) && common(required, terms(item)) === required.size);
}

function ranked(dialogue, id, candidates, risk) {
  const { target, focus, category, coveredTopic } = stageContext.get(dialogue) || scopeOf(dialogue.buyer, []);
  const required = risk ? new Set([...terms(risk)].filter((word) => !target.has(word))) : coveredTopic;
  const descriptive = id === 'product' || id === 'audience';
  const valid = [];
  for (const candidate of candidates) {
    const { quote, text, context } = candidate;
    if (typeof quote !== 'string' || typeof text !== 'string') continue;
    if (id === 'product' && !(['description', 'product'].includes(candidate.kind) || supportsField('coverage', text) || purpose.test(text))) continue;
    if (id === 'audience' && candidate.kind !== 'audience' && !audienceFact.test(text)) continue;
    if (!descriptive && !supportsField(id, text)) continue;
    const quoteProducts = candidate.product ? terms(candidate.product) : products(quote);
    const ownTerms = terms(quote);
    const joined = text + ' ' + (context || '');
    const joinedTerms = terms(joined);
    if (target.size && !matchesProduct(target, quoteProducts, joinedTerms)) continue;
    if (!target.size && focus.size && !descriptive) {
      if (quoteProducts.size ? !common(focus, quoteProducts) : !common(focus, joinedTerms)) continue;
    }
    if (risk && !supportsRisk(candidate, required)) continue;
    if (!risk && id === 'coverage' && required.size && !common(required, ownTerms)) continue;
    const named = quoteProducts.size ? quoteProducts : products(text);
    const candidateTopic = named.size ? named : terms((context || '').replace(/\.\w{2,5}$/u, ''));
    const candidateCategory = categoryOfFact(candidate);
    const categoryMatch = category ? category === candidateCategory : !candidateTopic.size;
    if (descriptive && !target.size && (!category || !categoryMatch)) continue;
    if (descriptive && category && (candidateCategory || candidate.kind === 'product') && !categoryMatch) continue;
    const score = common(target, ownTerms) * 8 + common(target, joinedTerms) * 3 +
      common(focus, ownTerms) * 4 + common(focus, joinedTerms) + Number(categoryMatch) +
      (id === 'product' && candidate.kind !== 'product' ? 16 : 0);
    valid.push({ candidate, score, candidateTopic, categoryMatch });
  }
  if (!target.size && (!focus.size || descriptive) && valid.length > 1) {
    const productsSeen = new Set(valid.map(({ candidateTopic }) => [...candidateTopic].sort().join(' ')).filter(Boolean));
    if (productsSeen.size > 1) return [];
  }
  return valid.filter(({ categoryMatch }) => target.size || focus.size || categoryMatch).sort((a, b) => b.score - a.score);
}

function optionFacts(dialogue, candidates) {
  const { category, namedProduct, target } = stageContext.get(dialogue) || scopeOf(dialogue.buyer, []);
  const prose = candidates.find((candidate) => !candidate.kind && optionsFact.test(candidate.text) &&
    (!category || categoryOfFact(candidate) === category) &&
    (namedProduct.size ? common(namedProduct, products(candidate.text)) === namedProduct.size : !!category));
  if (prose) return [prose];
  if (!category || namedProduct.size) return [];
  const options = candidates.filter((candidate) => candidate.kind === 'product' && categoryOfFact(candidate) === category)
    .sort((a, b) => common(target, terms(b.product)) - common(target, terms(a.product)));
  return [...new Map(options.map((item) => [item.product.toLocaleLowerCase('ru'), item])).values()].slice(0, 3);
}

function generalTopics(text) {
  const topics = terms(text);
  for (const word of vagueGeneral) topics.delete(word);
  for (const [topic, pattern] of relatedTopics) {
    if (pattern.test(text)) topics.add(topic);
  }
  return topics;
}

const weekend = /(?:выходн\p{L}*|(?:суббот|воскресен)\p{L}*)/iu;
const weekendPhrase = new RegExp(String.raw`(?<!\p{L})(?:на|по|в)\s+${weekend.source}`, 'iu');
const openScheduleQuestion = /^(?:(?:а|и)\s+)?(?:есть\s+(?:ли\s+)?что-(?:нибудь|то)|что(?:-нибудь|-то)?\s+есть)$/iu;
const weekendDays = [/суббот/iu, /воскресен/iu];
const studyGroup = /^(?:учебная\s+)?группа\s+[^.!?]{1,60}?\s+(?:начина\p{L}*|старту\p{L}*|занима\p{L}*|учится|собира\p{L}*)/iu;
const startSchedule = /\b\d{1,2}:\d{2}\b/u;
const namedGroup = /групп\p{L}*\s+([\p{L}-]{0,5}\d{1,4})(?![\p{L}\d])/iu;
const liveAvailability = /свободн\p{L}*\s+мест|мест\p{L}*\s+(?:осталось|есть|свободно)|(?:сколько|есть\s+ли)\s+(?:ещ[её]\s+)?мест/iu;
const scheduleWords = /(?<!\p{L})(?:после\s+школы(?!\p{L})|(?:выходн|будн|суббот|воскресен|групп|расписани|занят|реб[её]н|класс|учебн|занима|сын|доч)\p{L}*)|\d+:\d+/giu;
const scheduleRestriction = /(?:выходн\p{L}*|(?:суббот|воскресен)\p{L}*)[\p{Zs}]*(?:не\s+(?:могу|можем|подход\p{L}*|получается)|никак)/iu;

function weekendFacts(dialogue, candidates) {
  const { buyer } = dialogue;
  const asksAboutSchedule = /групп|занят|урок|курс|расписани/iu.test(buyer) || buyer.split(/[.!?;\n]+/u).some((clause) =>
    weekendPhrase.test(clause) && openScheduleQuestion.test(clause.replace(weekendPhrase, ' ').replace(/[,\s]+/gu, ' ').trim()));
  if (!weekend.test(buyer) || !asksAboutSchedule) return;
  if (liveAvailability.test(buyer) || scheduleRestriction.test(buyer)) return [];
  const { target, namedProduct } = stageContext.get(dialogue) || scopeOf(buyer, []);
  const topic = generalTopics(buyer.replace(scheduleWords, ' '));
  const days = weekendDays.filter((day) => day.test(buyer));
  const requestedGroup = namedGroup.exec(buyer)?.[1].toLocaleLowerCase('ru');
  const sections = new Map();
  for (const fact of candidates) {
    const key = `${fact.sourceIndex}:${fact.context}`;
    if (!sections.has(key)) sections.set(key, []);
    sections.get(key).push(fact);
  }
  const matches = [];
  for (const section of sections.values()) {
    const title = terms(section[0].context || '');
    if (namedProduct.size && common(namedProduct, title) !== namedProduct.size) continue;
    const subject = new Set([...title, ...section.flatMap(({ text }) => [...terms(text)])]);
    const topicScore = common(topic, subject) * 3 + common(topic, title) * 2;
    const earlierSubject = target.size > 0 && common(target, title) === target.size;
    const score = topicScore + Number(earlierSubject);
    if (!requestedGroup && !namedProduct.size && topic.size && !score) continue;
    for (const [index, fact] of section.entries()) {
      if (!weekend.test(fact.text) || !startSchedule.test(fact.text) || !days.every((day) => day.test(fact.text)) ||
          /не\s+(?:проход|провод|занима|работа)\p{L}*/iu.test(fact.text)) continue;
      const start = section[index - 1];
      const linkedStart = !studyGroup.test(fact.text) && start?.paragraph !== undefined && start.paragraph === fact.paragraph && studyGroup.test(start.text);
      if (!linkedStart && !/групп|занят|урок|курс|расписани/iu.test(fact.text)) continue;
      const group = namedGroup.exec(linkedStart ? start.text : fact.text)?.[1].toLocaleLowerCase('ru');
      if (requestedGroup && group !== requestedGroup) continue;
      matches.push({ score, facts: linkedStart ? [start, fact] : [fact] });
    }
  }
  matches.sort((a, b) => b.score - a.score);
  const [first, second] = matches;
  return first && first.score !== second?.score ? first.facts : [];
}

const courseStart = /когда\s+(?:(?:у\s+вас\s+)?старт|начина\p{L}*|начн[её]т\p{L}*|перв(?:ый\s+урок|ое\s+занятие))/iu;
const courseTeacher = /кто\s+(?:вед[её]т|препода[её]т|будет\s+вести)|како[йя]\s+преподаватель/iu;
const courseLessons = /сколько\s+(?:всего\s+)?(?:занятий|уроков)/iu;

function courseFollowupFacts(dialogue, candidates) {
  const { buyer, fields } = dialogue;
  const previous = stageContext.get(dialogue)?.previousBuyer;
  const starts = courseStart.test(buyer);
  const teacher = courseTeacher.test(buyer);
  const lessons = courseLessons.test(buyer);
  const cost = fields.some(({ id }) => id === 'price');
  if (!previous || !weekend.test(previous) || weekend.test(buyer) || liveAvailability.test(buyer) ||
      !(starts || teacher || lessons || cost) || fields.some(({ id }) => id !== 'price')) return;
  const schedule = weekendFacts({ buyer: previous }, candidates);
  const group = schedule?.find(({ text }) => studyGroup.test(text));
  if (!group) return;
  const subject = terms(group.context || '');
  const explicit = scopeOf(buyer, []).target;
  if (!subject.size || (explicit.size && common(explicit, subject) !== explicit.size)) return;

  const section = candidates.filter(({ sourceIndex, context }) => sourceIndex === group.sourceIndex && context === group.context);
  const facts = [];
  if (starts) facts.push(group);
  for (const [needed, pattern, field] of [
    [teacher, /^(?:[Пп]реподаватель|[Вв]ед[её]т)\s+(?:[—–:-]\s*)?\p{Lu}\p{Ll}/u],
    [lessons, /(?:в\s+курсе|курс\s+включа\p{L}*)\s+\d+\s+(?:заняти\p{L}*|урок\p{L}*)/iu],
    [cost, /^(?:полный|весь)\s+(?:групповой\s+)?(?:курс|цикл)(?!\p{L}).*(?:стоит|стоимость)/iu, 'price']
  ]) {
    if (!needed) continue;
    const matches = [...new Map(section.filter(({ text }) => pattern.test(text) && (!field || supportsField(field, text)))
      .map((fact) => [fact.quote, fact])).values()];
    if (matches.length !== 1) return;
    facts.push(field ? { ...matches[0], field } : matches[0]);
  }
  return facts;
}

const recording = /(?<!\p{L})(?:запис(?:ь|и|ей|ью|ям|ями|ях)|видеозапис\p{L}*)(?!\p{L})/iu;
const learningMaterials = /(?<!\p{L})(?:материал\p{L}*|методич\p{L}*)(?!\p{L})/iu;
const courseCompletion = /после\s+(?:(?:окончани\p{L}*|завершени\p{L}*)\s+)?(?:группов\p{L}*\s+)?курс\p{L}*/iu;
const separatePurchase = /(?:отдельн\p{L}*\s+(?:покуп\p{L}*|куп\p{L}*)|для\s+самостоятельн\p{L}*\s+подготовк\p{L}*)/iu;
const recordingStart = /(?:со\s+дня|от\s+даты|после)\s+(?:(?:кажд|конкретн)\p{L}*\s+)?(?:урок|заняти)\p{L}*/iu;
const storagePeriod = /(?:доступ\p{L}*|хран\p{L}*|оста[еёю]\p{L}*|сохран\p{L}*)[^0-9.!?]{0,90}(\d+\s+(?:(?:рабоч\p{L}*|календарн\p{L}*)\s+)?(?:час\p{L}*|д(?:ень|ня|ней)|недел\p{L}*|месяц\p{L}*|год\p{L}*|лет))(?!\p{L})/iu;
const storageClauses = /;|,\s*(?:а|но|тогда\s+как)\s+|\s+и\s+(?=(?:запис(?:ь|и)|видеозапис\p{L}*|материал\p{L}*|методич\p{L}*)\s+(?:доступ|хран|лежа|оста|сохран))/iu;

function accessPeriodFacts(dialogue, candidates) {
  const { buyer } = dialogue;
  const topics = [recording, learningMaterials].filter((topic) => topic.test(buyer));
  if (!topics.length || !/доступ|хран|лежа|остаю|остан|сохран/iu.test(buyer)) return;
  const facts = [];
  for (const topic of topics) {
    const anchor = topic === recording ? recordingStart : separatePurchase.test(buyer) ? separatePurchase
      : courseCompletion.test(buyer) ? courseCompletion : null;
    const matched = candidates.flatMap((fact) => {
      return fact.text.split(storageClauses).flatMap((clause) => {
        if (!topic.test(clause) || (anchor && !anchor.test(clause))) return [];
        const period = storagePeriod.exec(clause)?.[1];
        return period ? [{ fact, period: period.toLocaleLowerCase('ru').replace(/\s+/gu, ' ') }] : [];
      });
    });
    if (new Set(matched.map(({ period }) => period)).size !== 1) return [];
    facts.push(matched[0].fact);
  }
  return facts;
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
    if (target.size && !matchesProduct(target, named, terms(text + ' ' + (context || '')))) continue;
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
  if (!['warm', 'hot'].includes(dialogue.stage)) return [];
  const followup = courseFollowupFacts(dialogue, candidates);
  if (followup?.length) return followup;
  const access = accessPeriodFacts(dialogue, candidates);
  if (!dialogue.fields.length) return access ?? weekendFacts(dialogue, candidates) ?? generalFacts(dialogue, candidates);
  return dialogue.fields.flatMap(({ id, risk }) => {
    if (id === 'options') return optionFacts(dialogue, candidates).map((fact) => ({ ...fact, field: id }));
    if (id === 'term' && access) return access.map((fact) => ({ ...fact, field: id }));
    const [match] = ranked(dialogue, id, candidates, risk);
    return match ? [{ ...match.candidate, field: id, ...(risk && { risk }) }] : [];
  });
}
