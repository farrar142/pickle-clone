/* global chrome */
const LEVELS = ['ask_always', 'ask_irreversible', 'ask_when_needed'];
const $ = (id) => document.getElementById(id);

function show(status) {
  $('state').textContent = !status ? 'PC 프로그램 연결 안 됨' : !status.online ? '서버 연결 안 됨' : status.running ? '일하는 중' : '켜짐';
  $('main').hidden = !status;
  if (!status) return;
  $('name').textContent = status.pcName;
  $('account').textContent = status.displayName;
  $('level').value = status.level;
  // 여기서는 낮추기만 한다.
  for (const option of $('level').options) option.disabled = LEVELS.indexOf(option.value) > LEVELS.indexOf(status.level);
  $('stop').disabled = !status.running;
}

const send = async (message = {}) => show(await chrome.runtime.sendMessage(message));

$('level').addEventListener('change', (e) => send({ command: 'lower', level: e.target.value }));
$('stop').addEventListener('click', () => send({ command: 'stop' }));
$('disconnect').addEventListener('click', () => {
  if (!$('warning').hidden) return send({ command: 'disconnect' });
  $('warning').hidden = false;
  $('disconnect').textContent = '끊기 확인';
});
// PC 프로그램이 상태를 바꾸면 따라간다.
chrome.runtime.onMessage.addListener((message) => {
  if (message.status !== undefined) show(message.status);
});
void send();
