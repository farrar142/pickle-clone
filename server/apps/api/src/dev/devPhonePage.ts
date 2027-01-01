// 개발용 받는 화면의 HTML 과 브라우저 스크립트. 빌드 없이 그대로 내보낸다.

export const DEV_PHONE_HTML = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>개발용 받는 화면</title>
<style>
:root{--bg:#FBF9F4;--surface:#fff;--ink:#1B1C19;--primary:#1E6B45;--on-primary:#fff;--danger:#A8322D;--line:#E4E1D8;--radius:12px}
body{font-family:"Apple SD Gothic Neo","Hiragino Sans",system-ui,sans-serif;background:var(--bg);color:var(--ink);margin:0 auto;max-width:480px;padding:16px}
[hidden]{display:none!important}
section{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:16px;margin-bottom:12px}
h1{font-size:20px}h2{font-size:17px;margin:0 0 4px}p{margin:4px 0}
button,input{font:inherit;border-radius:var(--radius);padding:10px 14px}
input{border:1px solid var(--line);width:100%;box-sizing:border-box;margin-bottom:8px}
button{border:1px solid var(--primary);background:var(--surface);color:var(--primary);margin:6px 6px 0 0}
button.main{background:var(--primary);color:var(--on-primary)}
button.danger{border-color:var(--danger);color:var(--danger)}
#error{color:var(--danger)}
</style></head>
<body>
<h1>개발용 받는 화면</h1>
<p id="error" role="alert"></p>
<form id="login" hidden><input id="token" type="password" autocomplete="off" aria-label="토큰" placeholder="토큰"><button class="main">들어가기</button></form>
<main id="list" hidden></main>
<script src="/__dev/phone/livekit.js"></script>
<script src="/__dev/phone/app.js"></script>
</body></html>`;

export const DEV_PHONE_SCRIPT = `(() => {
  'use strict';
  const POLL_MS = 2000;
  const STATUS = { calling: '거는 중', active: '통화 중', waiting_owner: '주인 답 기다림' };
  const SCRIPTS = [['accept', '바로 승낙'], ['other_time', '다른 시각을 제안'], ['deposit', '선결제를 요구'], ['unknown', '카드에 없는 것을 물음'], ['hangup', '중간에 끊음']];
  const $ = (id) => document.getElementById(id);
  const error = (text) => { $('error').textContent = text; };
  /** 이 화면이 받은 전화. */
  let mine = null;
  let drawn = '';

  async function api(method, path, body) {
    const res = await fetch('/__dev/phone' + path, {
      method,
      headers: { 'x-dev-phone': '1', ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error((data && data.error && data.error.message) || '요청에 실패했어요'), { status: res.status });
    return data;
  }

  function hangUp() {
    if (!mine) return;
    if (mine.room) void mine.room.disconnect();
    document.querySelectorAll('audio').forEach((a) => a.remove());
    mine = null;
    drawn = '';
  }

  async function join(id) {
    const joined = await api('POST', '/calls/' + id + '/pick-up');
    const room = new LivekitClient.Room();
    mine = { id, room };
    room.on(LivekitClient.RoomEvent.TrackSubscribed, (track) => {
      if (track.kind === 'audio') document.body.appendChild(track.attach());
    });
    room.on(LivekitClient.RoomEvent.AudioPlaybackStatusChanged, () => { drawn = ''; void refresh(); });
    await room.connect(joined.url, joined.token);
    await room.startAudio().catch(() => {});
  }

  async function mic() {
    if (!navigator.mediaDevices) throw new Error('마이크는 https 또는 localhost 주소에서만 켤 수 있어요');
    await mine.room.localParticipant.setMicrophoneEnabled(true);
  }

  function button(label, run, kind) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    if (kind) b.className = kind;
    b.onclick = async () => {
      b.disabled = true;
      error('');
      try { await run(); } catch (e) { error(e.message); b.disabled = false; }
      drawn = '';
      await refresh();
    };
    return b;
  }

  function text(tag, value) {
    const el = document.createElement(tag);
    el.textContent = value;
    return el;
  }

  function card(call) {
    const el = document.createElement('section');
    el.append(text('h2', '연습 전화 · 내가 ' + call.label + ' 역할'), text('p', call.owner + ' · ' + STATUS[call.status]), text('p', call.purpose));
    const act = (name) => () => api('POST', '/calls/' + call.id + '/' + name);
    if (call.status === 'calling') {
      el.append(button('받기', () => join(call.id), 'main'), button('거절', act('decline')), button('무응답', act('no-answer')), button('연결 실패', act('fail'), 'danger'));
    } else if (mine && mine.id === call.id) {
      if (mine.room && !mine.room.canPlaybackAudio) el.append(button('소리 켜기', () => mine.room.startAudio(), 'main'));
      if (!mine.scripted) {
        for (const [script, label] of SCRIPTS) {
          el.append(button(label, async () => {
            await api('POST', '/calls/' + call.id + '/script', { script });
            mine.scripted = true;
          }));
        }
      }
      el.append(button('직접 말하기', mic), button('끊기', act('end'), 'danger'));
    }
    return el;
  }

  async function refresh() {
    let calls;
    try {
      calls = (await api('GET', '/calls')).calls;
    } catch (e) {
      if (e.status !== 401) return error(e.message);
      hangUp();
      $('login').hidden = false;
      $('list').hidden = true;
      return;
    }
    $('login').hidden = true;
    $('list').hidden = false;
    if (mine && !calls.some((c) => c.id === mine.id)) hangUp();
    const next = JSON.stringify(calls);
    if (next === drawn) return;
    drawn = next;
    $('list').replaceChildren(...(calls.length ? calls.map(card) : [text('p', '걸려 온 전화가 없어요')]));
  }

  $('login').onsubmit = async (event) => {
    event.preventDefault();
    error('');
    try {
      await api('POST', '/login', { token: $('token').value });
      $('token').value = '';
      await refresh();
    } catch (e) {
      error(e.message);
    }
  };

  async function poll() {
    if ($('login').hidden) await refresh();
    setTimeout(poll, POLL_MS);
  }
  void refresh().then(() => setTimeout(poll, POLL_MS));
})();
`;
