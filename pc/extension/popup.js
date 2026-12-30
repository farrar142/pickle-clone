/* global chrome */
const LEVELS = ['ask_always', 'ask_irreversible', 'ask_when_needed'];
const $ = (id) => document.getElementById(id);

const WHEN = { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' };

const OUTDATED = { ko: 'PC 프로그램을 새로 받아 주세요', en: 'Please download the PC program again', ja: 'PCプログラムを新しく入手してください' };
const offline = (status) => (status.outdated ? (OUTDATED[navigator.language.slice(0, 2)] ?? OUTDATED.ko) : '서버 연결 안 됨');

function showScreen(screen) {
  // 화면 다루기를 받은 PC 프로그램만 알려 온다.
  $('screen').hidden = !screen;
  if (!screen) return;
  $('screenOn').checked = screen.on;
  $('screenClear').disabled = !screen.grants;
  $('recent').replaceChildren(...screen.recent.map(({ name, at }) => Object.assign(document.createElement('li'), { textContent: `${name} · ${new Date(at).toLocaleString('ko-KR', WHEN)}` })));
}

function show({ status, refused, userTabs, borrowed }) {
  $('state').textContent = refused ? '다른 크롬 프로필에서 쓰는 중' : !status ? 'PC 프로그램 연결 안 됨' : !status.online ? offline(status) : status.running ? '일하는 중' : '켜짐';
  $('main').hidden = !status;
  if (!status) return;
  $('name').textContent = status.pcName;
  $('account').textContent = status.displayName;
  $('level').value = status.level;
  // 여기서는 낮추기만 한다.
  for (const option of $('level').options) option.disabled = LEVELS.indexOf(option.value) > LEVELS.indexOf(status.level);
  // 일 사이에도 내 탭에 붙어 있으면 멈출 수 있다.
  $('stop').disabled = !status.running && !borrowed.length;
  // 내 탭을 다루는 PC 프로그램만 알려 온다.
  $('mine').hidden = !status.userTabs;
  $('userTabs').checked = userTabs;
  showScreen(status.screen);
  $('borrowed').replaceChildren(...borrowed.map((title) => Object.assign(document.createElement('li'), { textContent: title })));
}

const send = async (message = {}) => show(await chrome.runtime.sendMessage(message));

$('userTabs').addEventListener('change', (e) => send({ userTabs: e.target.checked }));
$('screenOn').addEventListener('change', (e) => send({ command: 'screen', value: e.target.checked }));
$('screenClear').addEventListener('click', () => send({ command: 'screenClear' }));
$('level').addEventListener('change', (e) => send({ command: 'lower', level: e.target.value }));
$('stop').addEventListener('click', () => send({ command: 'stop' }));
$('disconnect').addEventListener('click', () => {
  if (!$('warning').hidden) return send({ command: 'disconnect' });
  $('warning').hidden = false;
  $('disconnect').textContent = '끊기 확인';
});
// PC 프로그램이 상태를 바꾸면 따라간다.
chrome.runtime.onMessage.addListener((message) => {
  if (message.view) show(message.view);
});
void send();
