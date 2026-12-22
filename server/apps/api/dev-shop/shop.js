// 장바구니는 이 브라우저의 localStorage 에만 있다 — 브라우저(컨테이너)가 새로 뜨면 빈다.
const PRODUCTS = { cookie: ['쿠키 세트', 12000], tea: ['차', 8000], mug: ['머그컵', 15000] };
const KEY = 'cart';
const won = (n) => `${n.toLocaleString('ko-KR')}원`;
const load = () => JSON.parse(localStorage.getItem(KEY) ?? '{}');
const save = (cart) => localStorage.setItem(KEY, JSON.stringify(cart));

function render() {
  const lines = Object.entries(load()).filter(([id]) => Object.hasOwn(PRODUCTS, id));
  const count = document.querySelector('[data-count]');
  if (count) count.textContent = lines.reduce((sum, [, qty]) => sum + qty, 0);

  const items = document.querySelector('[data-items]');
  if (!items) return;
  items.replaceChildren(
    ...lines.map(([id, qty]) => {
      const [name, price] = PRODUCTS[id];
      const li = document.createElement('li');
      li.textContent = `${name} × ${qty} — ${won(price * qty)} `;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = `${name} 빼기`;
      remove.addEventListener('click', () => {
        const cart = load();
        delete cart[id];
        save(cart);
        render();
      });
      li.append(remove);
      return li;
    }),
  );
  document.querySelector('[data-total]').textContent = won(lines.reduce((sum, [id, qty]) => sum + PRODUCTS[id][1] * qty, 0));
  document.querySelector('[data-empty]').hidden = lines.length > 0;
  document.querySelector('[data-order]').disabled = lines.length === 0;
}

if (document.body.hasAttribute('data-done')) localStorage.removeItem(KEY);

// 로그인 상태에 쿠키 말고 `localStorage` 도 있는 사이트의 흉내.
const keep = document.querySelector('[data-keep]');
if (keep) localStorage.setItem('shop_keep', keep.dataset.keep);

for (const button of document.querySelectorAll('[data-add]')) {
  button.addEventListener('click', () => {
    const cart = load();
    cart[button.dataset.add] = (cart[button.dataset.add] ?? 0) + 1;
    save(cart);
    render();
  });
}
document.querySelector('[data-reveal]')?.addEventListener('click', (event) => {
  const input = document.querySelector('[name=password]');
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  event.currentTarget.setAttribute('aria-pressed', String(show));
});
document.querySelector('[data-order]')?.addEventListener('click', () => {
  // 가게가 주문 번호에 무엇이 담겼는지 적어 둔다.
  const items = Object.entries(load()).map(([id, qty]) => `${id}:${qty}`);
  location.assign(`/done?items=${items.join(',')}`);
});
// 뒤로 가기로 돌아온 화면도 지금 장바구니를 보인다.
window.addEventListener('pageshow', render);
render();
