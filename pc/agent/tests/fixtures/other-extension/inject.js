// 비밀번호 관리자처럼 페이지에 자기 확장의 프레임을 넣는다. `?other=shadow` 면 닫힌 shadow root 안에.
/* global chrome */
const mode = new URLSearchParams(location.search).get('other');
if (mode) {
  const frame = document.createElement('iframe');
  frame.src = chrome.runtime.getURL('frame.html');
  frame.addEventListener('load', () => document.documentElement.setAttribute('data-other', 'loaded'));
  const host = document.createElement('div');
  (mode === 'shadow' ? host.attachShadow({ mode: 'closed' }) : host).append(frame);
  document.body.append(host);
}
