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
    Number(left.amountError) + Number(left.statusError) + ' / ' + (Number(right.amountError) + Number(right.statusError))].join(' | ') + ' |';
});
const summary = [
  ['Медиана активных действий, мс', pair('activeMs')],
  ['Медиана от разбора запроса до отправки, мс', pair('toLinkMs')],
  ['Медиана числа действий', pair('actions')],
  ['Медиана времени от оплаты до сверки, мс', pair('paidToVerifiedMs')],
  ['Ошибки суммы', pair('amountError', count)],
  ['Ошибки статуса', pair('statusError', count)]
];

const title = '# Замер и окупаемость\n\n';
const context = [
  'Парный технический прогон · ' + stamp + ' МСК · ' + rows.length + ' тестовых диалогов.',
  '',
  'Для каждого запроса воспроизведены ручные шаги в учебном интерфейсе прайса и кабинета и путь с расширением. Оператор обоих интерфейсов — Playwright в отдельном профиле Chromium. Порядок чередовался. Оплаты выполнялись в симуляторе MCP. Провайдер разбора · ' + (report.model === 'ollama' ? 'Ollama с локальной моделью.' : 'локальный сценарный разбор.'),
  '',
  'Активное время измерялось суммой длительностей действий браузера. Интервал до отправки ссылки включает ожидание модели и MCP. Сверка после действия покупателя измерена отдельно. Покупательское ожидание исключено, действие покупателя симулируется. Пилот со штатным менеджером нужен для оценки рабочего времени и ошибок человека.',
  '',
  'В ячейках с парой сначала указан ручной путь, затем путь с расширением.',
  ''
].join('\n');

const tables = [
  '| Диалог | Тариф и количество | Первый путь | Сумма, ₽ | Активные действия, мс | До отправки, мс | Действия | Оплата → сверка, мс | Ошибки |',
  '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ...pairRows,
  '',
  '| Показатель | Ручной путь | С расширением |',
  '| --- | ---: | ---: |',
  ...summary.map(([label, [left, right]]) => '| ' + label + ' | ' + fmt(left, 1) + ' | ' + fmt(right, 1) + ' |'),
  '',
  'Среднее парное сокращение длительности действий автоматического оператора составило ' + fmt(savings, 1) + ' мс. Число действий снизилось с девяти до четырёх. Сотруднику остаются разбор, подтверждение, вставка и отправка. Применимость результатов ко времени сотрудников требует замера в рабочем процессе.',
  ''
].join('\n');

const finances = [
  '## Сценарий окупаемости',
  '',
  '| Допущение | Значение |',
  '| --- | ---: |',
  '| Подходящие диалоги в месяц | 350 |',
  '| Стоимость часа менеджера | 900 ₽ |',
  '| Модель и вычисления | 1,50 ₽ за диалог |',
  '| Инфраструктура | 500 ₽ в месяц |',
  '| Поддержка | 1 000 ₽ в месяц |',
  '| Внедрение | 8 000 ₽ единовременно |',
  '',
  'Экономия часов равна средней экономии секунд на диалог, умноженной на 350 и делённой на 3 600. При 35 секундах рабочего времени это 3,40 часа и 3 063 ₽ в месяц. С учётом 2 025 ₽ ежемесячных затрат чистый эффект составит около 1 038 ₽ в месяц, а условный срок окупаемости — 7,7 месяца. Расчёт требует, чтобы высвобождённое время было использовано в работе.',
  '',
  'Для положительного ежемесячного эффекта при этих допущениях нужно экономить больше 23,1 секунды на диалог. Показатель 35 секунд — сценарное допущение. Фактический срок окупаемости, конверсия и выручка пока не измерены.',
  '',
  'Воспроизведение · `npm run benchmark`. Для сквозного прогона с локальной моделью · `BROWSER_MODEL=ollama npm run benchmark`.',
  ''
].join('\n');

process.stdout.write(title + context + '\n' + tables + '\n' + finances);
