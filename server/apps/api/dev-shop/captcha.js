// 가짜 캡차: 확인란·끝까지 끈 슬라이더·같은 글이 다 맞으면 낸다.
const form = document.querySelector('[data-captcha]');
const handle = form.querySelector('[data-handle]');
const { human, slider, word } = form.elements;
let grabbed = null;
let sent = false;

function check() {
  if (sent || !human.checked || slider.value !== '100' || word.value.trim() !== form.dataset.captcha) return;
  sent = true;
  form.requestSubmit();
}
function move(x) {
  const max = handle.parentElement.clientWidth - handle.offsetWidth;
  const left = Math.min(max, Math.max(0, x));
  handle.style.left = `${left}px`;
  slider.value = String(Math.round((left / max) * 100));
}

handle.addEventListener('pointerdown', (event) => {
  grabbed = event.clientX - handle.offsetLeft;
  handle.setPointerCapture(event.pointerId);
});
handle.addEventListener('pointermove', (event) => {
  if (grabbed !== null) move(event.clientX - grabbed);
});
handle.addEventListener('pointerup', () => {
  grabbed = null;
  if (slider.value !== '100') move(0);
  check();
});
form.addEventListener('input', check);
