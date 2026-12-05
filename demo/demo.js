const fixtures = {
  501: { name: 'Марина Соколова', initials: 'МС', color: 'blue', lines: [
    ['staff', 'Здравствуйте! Могу помочь подобрать тариф на новый поток.'],
    ['buyer', 'Берём «Стандарт» на двоих, пришлите ссылку.']
  ] },
  502: { name: 'Алексей Иванов', initials: 'АИ', color: 'orange', lines: [
    ['staff', 'Здравствуйте! Остались места на декабрьский курс.'],
    ['buyer', 'Берём «Стандарт» на двоих. Вы обещали 1 800 ₽ за место. Пришлите ссылку.']
  ] },
  503: { name: 'Ольга Волкова', initials: 'ОВ', color: 'green', lines: [
    ['staff', 'Здравствуйте! Остались места на мастер-класс.'],
    ['buyer', 'Берём «Стандарт» на двоих, пришлите ссылку.']
  ] }
};
const canned = {
  again: 'Скиньте ссылку ещё раз, пожалуйста.',
  paid: 'Я уже оплатила. Деньги дошли?',
  quote: 'Что входит в тариф «Плюс»?',
  new: 'Оформите два места на тариф «Плюс», пришлите ссылку.'
};
const rooms = new Map(Object.entries(fixtures).map(([id, room]) => [id, {
  ...room, lines: room.lines.map(([from, text], idx) => ({ id: idx + 1, from, text }))
}]));
let roomId;
const byId = (id) => document.getElementById(id);

function paint() {
  const previousRoom = roomId;
  roomId = rooms.has(location.hash.slice(1)) ? location.hash.slice(1) : '501';
  const room = rooms.get(roomId);
  document.querySelectorAll('[data-chat]').forEach((btn) => btn.setAttribute('aria-current', String(btn.dataset.chat === roomId)));
  document.querySelector('.MiddleHeader .title').textContent = room.name;
  byId('room-avatar').textContent = room.initials;
  byId('room-avatar').className = 'avatar ' + room.color;
  const old = document.querySelector('.MessageList');
  const list = previousRoom === roomId ? old : old.cloneNode(false);
  list.replaceChildren();
  const marker = document.createElement('span');
  marker.textContent = 'Учебная переписка';
  marker.className = 'day';
  list.append(marker);
  for (const { id, from, text } of room.lines) {
    const bubble = document.createElement('div');
    bubble.className = 'Message' + (from === 'staff' ? ' own' : '');
    bubble.dataset.messageId = String(id);
    const content = document.createElement('p');
    content.className = 'text-content';
    content.textContent = text;
    const time = document.createElement('span');
    time.className = 'message-meta';
    time.textContent = from === 'staff' ? 'Менеджер' : room.name.split(' ')[0];
    bubble.append(content, time);
    list.append(bubble);
  }
  if (list !== old) old.replaceWith(list);
  list.scrollTop = list.scrollHeight;
}

function append(from, text) {
  const room = rooms.get(roomId);
  room.lines.push({ id: room.lines.at(-1).id + 1, from, text });
  paint();
}

document.querySelectorAll('[data-chat]').forEach((btn) => btn.addEventListener('click', () => { location.hash = btn.dataset.chat; }));
byId('buyer').addEventListener('submit', (event) => {
  event.preventDefault();
  append('buyer', canned[byId('buyer-line').value]);
});
byId('composer').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = byId('editable-message-text');
  const text = input.innerText.trim();
  if (text) append('staff', text);
  input.textContent = '';
});
window.addEventListener('hashchange', () => {
  byId('editable-message-text').textContent = '';
  paint();
});
for (const [id, css] of [['theme', 'theme-dark'], ['accent', 'alt-accent']]) {
  byId(id).addEventListener('click', () => {
    const on = document.documentElement.classList.toggle(css);
    byId(id).setAttribute('aria-pressed', String(on));
    if (id === 'theme') byId(id).textContent = on ? 'Светлая тема' : 'Тёмная тема';
  });
}
if (!rooms.has(location.hash.slice(1))) history.replaceState(null, '', '#501');
paint();
