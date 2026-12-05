const words = ['ноль', 'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять', 'десять',
  'одиннадцать', 'двенадцать', 'тринадцать', 'четырнадцать', 'пятнадцать', 'шестнадцать',
  'семнадцать', 'восемнадцать', 'девятнадцать', 'двадцать'];
const counted = new Map(words.flatMap((word, number) => [[word, number], [word.replace(/ь$/u, 'и'), number]]));
for (const [word, number] of [['одного', 1], ['одно', 1], ['двух', 2], ['две', 2], ['трех', 3], ['четырех', 4]]) {
  counted.set(word, number);
}
const money = String.raw`\d{1,7}(?:[ \u00a0\u202f]\d{3})*(?:[.,]\d{1,2})?`;
const payment = new RegExp(String.raw`(?:заплатил\p{L}*|оплатил\p{L}*|внесл\p{L}*)[^0-9.!?]{0,80}(${money})(?!\d)`, 'iu');
const progress = /(?:прошло|прошли|провели|проведено)\s+(\p{L}+|\d{1,3})\s+(?:урок\p{L}*|заняти\p{L}*)\s+из\s+(\p{L}+|\d{1,3})(?![\p{L}\d])/iu;
const pluralRule = /возвращ\p{L}*\s+стоимост\p{L}*\s+оставш\p{L}*\s+(?:групп\p{L}*\s+)?заняти\p{L}*\s+пропорциональн/iu;
const paidBasis = /фактическ\p{L}*\s+оплат\p{L}*\s+курс\p{L}*\s+после\s+скидок/iu;
const missedRule = /прошл\p{L}*\s+по\s+расписани\p{L}*[^.!?]*считается\s+провед[её]н/iu;
export const courseRefundTerm = /^возврат\s+(?:обычно\s+)?оформля\p{L}*\s+в\s+течение\s+\d/iu;

function count(value) {
  return /^\d+$/u.test(value) ? Number(value) : counted.get(value.toLowerCase().replaceAll('ё', 'е'));
}

export function courseRefundCalculation(buyer, facts) {
  if (!/возврат|верн[её]тся|верну[тли]/iu.test(buyer)) return;
  const paid = payment.exec(buyer)?.[1];
  const lessons = progress.exec(buyer);
  if (!paid || !lessons) return;
  const [whole, fraction = ''] = paid.replace(/\s/gu, '').split(/[.,]/u);
  const paidMinor = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  const completed = count(lessons[1]);
  const total = count(lessons[2]);
  if (!paidMinor || paidMinor > 100_000_000 || !completed || !total || total > 200 || completed > total) return;
  const supporting = [pluralRule, paidBasis, missedRule].map((pattern) => facts.find(({ quote }) => pattern.test(quote)));
  if (supporting.some((fact) => !fact)) return;
  const remaining = total - completed;
  const refundMinor = paidMinor * remaining / total;
  if (!Number.isInteger(refundMinor)) return;
  const evidence = supporting.map(({ sourceIndex, quote }) => ({ sourceIndex, quote }));
  return { paidRubles: paidMinor / 100, total, completed, remaining, refundRubles: refundMinor / 100, evidence };
}
