import { readFile } from 'node:fs/promises';

const file = process.argv[2];
if (!file) throw new Error('Pass the benchmark JSON file');
const report = JSON.parse(await readFile(file, 'utf8'));
const rows = report.rows;
if (rows.length < 5) throw new Error('At least five paired rows are required');

function median(numbers) {
  const values = [...numbers].sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

const pair = (key, method = median) => ['manual', 'extension'].map((side) =>
  method(rows.map((row) => row[side][key])));
const count = (values) => values.filter(Boolean).length;
const fmt = (n, decimals = 0) => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: decimals }).format(n);
const savings = rows.reduce((sum, { manual, extension }) => sum + manual.activeMs - extension.activeMs, 0) / rows.length;
const stamp = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short',
  timeZone: 'Europe/Moscow' }).format(new Date(report.checkedAt));
const pairRows = rows.map((row) => {
  const left = row.manual;
  const right = row.extension;
  return '| ' + [row.id, row.sku === 'standard' ? 'Стандарт × ' + row.quantity : 'Плюс × ' + row.quantity,
    row.first === 'manual' ? 'Ручной' : 'Расширение', fmt(row.expectedMinor / 100),
    left.activeMs + ' / ' + right.activeMs, left.toLinkMs + ' / ' + right.toLinkMs,
    left.actions + ' / ' + right.actions, left.paidToVerifiedMs + ' / ' + right.paidToVerifiedMs,
    Number(left.amountError) + ' / ' + Number(right.amountError)].join(' | ') + ' |';
});
const summary = [
  ['Медиана активных действий, мс', pair('activeMs')],
  ['Медиана от разбора запроса до отправки, мс', pair('toLinkMs')],
  ['Медиана числа действий', pair('actions')],
  ['Медиана времени от оплаты до сверки, мс', pair('paidToVerifiedMs')],
  ['Ошибки суммы', pair('amountError', count)]
];

const modelLabel = {
  codex: 'Codex через локальный CLI',
  ollama: 'Ollama с локальной моделью',
  fixture: 'сценарный разбор'
}[report.model] || report.model;
const repetitionLabel = report.study === 'five-matched-repetitions'
  ? ' парных повторов одного диалога.'
  : ' парных тестовых сценариев.';
const title = '# Парный технический замер\n\n';
const context = [
  stamp + ' МСК · ' + rows.length + repetitionLabel,
  '',
  'Для каждого запроса воспроизведены ручные шаги в учебном интерфейсе прайса и кабинета и путь с расширением. Оператор обоих интерфейсов — Playwright в отдельном профиле Chromium. Порядок чередовался. Оплаты выполнялись в симуляторе MCP. Разбор · ' + modelLabel + '.',
  '',
  'Активное время измерялось суммой длительностей действий браузера. Интервал до отправки ссылки включает ожидание модели и MCP. Сверка после действия покупателя измерена отдельно. Покупательское ожидание исключено, действие покупателя симулируется. Пилот со штатным менеджером нужен для оценки рабочего времени и ошибок человека.',
  '',
  'В ячейках с парой сначала указан ручной путь, затем путь с расширением.',
  ''
].join('\n');

const tables = [
  '| Диалог | Тариф и количество | Первый путь | Сумма, ₽ | Активные действия, мс | До отправки, мс | Действия | Оплата → сверка, мс | Ошибки суммы |',
  '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ...pairRows,
  '',
  '| Показатель | Ручной путь | С расширением |',
  '| --- | ---: | ---: |',
  ...summary.map(([label, [left, right]]) => '| ' + label + ' | ' + fmt(left, 1) + ' | ' + fmt(right, 1) + ' |'),
  '',
  'Средняя парная разница в длительности действий автоматического оператора (ручной путь минус расширение) составила ' + fmt(savings, 1) + ' мс. Перенос результатов на рабочее время сотрудников требует замера с менеджером.',
  ''
].join('\n');

process.stdout.write(title + context + '\n' + tables + '\n');
