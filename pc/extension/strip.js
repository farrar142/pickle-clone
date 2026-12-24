// 피클 탭에만 넣는다. 다른 확장(비밀번호 관리자 등)이 페이지에 꽂은 프레임이 있으면 크롬이 그 탭의 디버거 명령을 모두 거절하므로 떼어 낸다.
/* global chrome */
(() => {
  // 다시 넣으면 관찰자를 더 만들지 않고 처음부터 한 번 더 훑는다.
  if (globalThis.pickleSweep) return void globalThis.pickleSweep();

  const own = `chrome-extension://${chrome.runtime.id}/`;
  const foreign = (el) => {
    if (!/^(IFRAME|FRAME|EMBED|OBJECT)$/.test(el.nodeName)) return false;
    const url = el.getAttribute('src') ?? el.getAttribute('data') ?? '';
    return /^chrome-extension:/i.test(url) && !url.startsWith(own);
  };
  const watched = new WeakSet();

  const visit = (node) => {
    if (!(node instanceof Element || node instanceof ShadowRoot)) return;
    for (const el of [node, ...node.querySelectorAll('*')]) {
      if (!(el instanceof Element)) continue;
      if (foreign(el)) el.remove();
      // 닫힌 shadow root 도 확장은 열어 볼 수 있다.
      const shadow = el instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(el) : null;
      if (!shadow) continue;
      watch(shadow);
      visit(shadow);
    }
  };

  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes') {
        if (foreign(r.target)) r.target.remove();
      } else r.addedNodes.forEach(visit);
    }
  });
  const watch = (root) => {
    if (watched.has(root)) return;
    watched.add(root);
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'data'] });
  };

  globalThis.pickleSweep = () => visit(document.documentElement);
  watch(document);
  globalThis.pickleSweep();
})();
