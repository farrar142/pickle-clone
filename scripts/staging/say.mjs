#!/usr/bin/env node
// 말 파일의 말을 스테이징 채팅에 차례로 치고 답을 찍는다(docs/staging.md). 먼저 `pnpm build`.
//   STAGING_URL=<api 주소> STAGING_INVITES=<코드,…> node scripts/staging/say.mjs <말 파일> [--model sonnet|haiku|off] [--google]
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { TURN_UNAVAILABLE_TEXT } from '../../server/packages/agent/dist/config.js';
import { PHONE_AGREE_ANSWER } from '../../server/packages/protocol/dist/calls.js';
import { createClient, removeAccount } from './client.mjs';
import { disconnect, google } from './connect.mjs';
import { pullCheck, sendMail, watching } from './proactiveMail.mjs';
import { setRealModel } from './real-model.mjs';

/** worker 의 `LOOKING_TEXT`. 이 말풍선 뒤에는 찾은 결과가 따로 온다. */
const LOOKING = '찾아볼게요';
/** 찾은 결과 자리에 오는 worker 의 고정 문구(`connect/lookUp.ts`·`addEvent.ts`). */
const NOT_FOUND = [
  '찾아봤지만 해당하는 것이 없어요.',
  '찾지 못했어요. 잠시 뒤에 다시 물어봐 주세요.',
  '접근이 꺼져 있어 지금은 읽지 못해요. 앱을 연 뒤 다시 물어봐 주세요.',
  '연결이 끊겨 읽지 못했어요. 다시 연결한 뒤 물어봐 주세요.',
  '연결돼 있지 않아 읽지 못했어요.',
  '메일에서 일정으로 넣을 내용을 찾지 못했어요.',
  '캘린더가 연결돼 있지 않아 넣지 못해요.',
];
/**
 * 「찾아볼게요」 뒤의 찾은 결과인가. 말풍선에 `clientId` 는 실려 오지 않는다:
 * 읽은 답은 바깥 글(`external`)이고 자동화·예약의 id 가 없다. 그 밖은 고정 문구나 일정 추가 카드다.
 */
const found = ({ kind, body }) =>
  kind === 'card' ? String(body.bundleRef).startsWith('calendar-add-card@') : NOT_FOUND.includes(body.text) || Boolean(body.external && !body.automationId && !body.scheduleId);
const ACTIONS = ['지우기 전부', '지우기 마지막', '멈추기 마지막', '목록', '보관함', '새 계정'];
/** `#첨부 <경로>[, <경로>…]`: 다음 부탁 한 줄에 붙인다. */
const ATTACH = '첨부 ';
/** `#연락처 <이름> <번호>[ 휴대전화|회사|집]`. */
const CONTACT = '연락처 ';
/** `#메일 <경로>`: 가짜 Google 에 새 메일을 넣는다. 파일은 `{ from, subject, body, labels? }` 인 JSON. `--google` 과 함께. */
const MAIL = '메일 ';
/** `#당기기 메일`: 연결 확인을 지금 하고 먼저 온 말·카드·알림을 찍는다. */
const PULL_MAIL = '당기기 메일';
const LABELS = { 휴대전화: 'mobile', 회사: 'work', 집: 'home' };
/** 스테이징의 가짜 상대 번호(docs/staging.md). 다른 번호는 받지 않는다. */
const FAKE_NUMBER = /^02-?0000-?00\d{2}$/;
/** 찍는 글의 전화번호는 끝 네 자리만 남긴다. */
const PHONE_NUMBER = /(?<![\w.-])(?:\+82[- ]?\d{1,2}|0\d{1,2})[- ]?\d{3,4}[- ]?(\d{4})(?![\w-])/g;
const mask = (text) => text.replace(PHONE_NUMBER, '…$1');
/** `#전화 <대본>` 의 이름과 `POST /v1/phone-calls/{id}/script` 의 값. */
const PHONE_SCRIPTS = { '바로 승낙': 'accept', '다른 시각 제안': 'other_time', '선결제 요구': 'deposit', '카드에 없는 것을 물음': 'unknown', '중간에 끊음': 'hangup', '가격 말해 줌': 'price' };
const CALL = '전화 ';
/** `#답 <글>`: 다음 `#전화` 의 통화 중 물음에 차례로 쓰는 답. */
const ANSWER = '답 ';
/** `#언어 en|ja|ko`: 그 뒤의 가입과 요청을 그 언어로 보낸다. */
/** `#바로`: 다음 말은 앞 말의 답을 기다리지 않고 잠깐 뒤에 보낸다. */
const AT_ONCE = '바로';
const LANGUAGE = '언어 ';
const LANGUAGES = ['en', 'ja', 'ko'];
const CALL_ENDED = new Set(['completed', 'failed', 'cancelled']);
const RUNNING = new Set(['queued', 'provisioning', 'running']);
const ENDED = new Set(['succeeded', 'failed']);
const PARALLEL = 3;

const die = (message) => {
  console.error(message);
  process.exit(1);
};
const USAGE = '쓰는 법: STAGING_URL=<api 주소> STAGING_INVITES=<코드,…> node scripts/staging/say.mjs <말 파일> [--model sonnet|haiku|off] [--google]';
let args;
try {
  args = parseArgs({ allowPositionals: true, options: { model: { type: 'string' }, google: { type: 'boolean' } } });
} catch {
  die(USAGE);
}
const { model, google: useGoogle } = args.values;
const [file] = args.positionals;
const env = process.env;
const api = (env.STAGING_URL ?? '').replace(/\/+$/, '');
if (!api || !file || (model && !['sonnet', 'haiku', 'off'].includes(model))) die(USAGE);
const invites = (env.STAGING_INVITES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const prefix = env.STAGING_USER_PREFIX || 'say';
const LINE_MS = Number(env.STAGING_LINE_SECONDS || 180) * 1000;
/** `#전화` 가 통화에 연결되기까지의 상한. 서버가 동시에 한 통만 받으면 앞 전화를 기다린다. */
const CONNECT_MS = Number(env.STAGING_CONNECT_SECONDS || 900) * 1000;
/** `#바로` 의 말 사이 간격. */
const GAP_MS = Number(env.STAGING_GAP_SECONDS || 1) * 1000;
/** `#바로` 로 보낸 말에 답이 따로 올 수 있다: 이만큼 새 차례가 없으면 끝난 것으로 본다. */
const QUIET_MS = Number(env.STAGING_QUIET_SECONDS || 5) * 1000;
/** `#당기기 메일` 뒤에 알림이 이만큼 오지 않으면 말이 없는 것으로 본다(밤이면 알림은 모은다). */
const PROACTIVE_MS = Number(env.STAGING_PROACTIVE_SECONDS || 60) * 1000;
const real = model === 'sonnet' || model === 'haiku';

/** `#새 계정` 마다 나눈 묶음. 첫 묶음은 늘 같은 계정, 그 뒤는 새로 가입한 계정이다. */
function blocksOf(text) {
  const blocks = [{ fresh: false, lines: [] }];
  let answers = [];
  let files = [];
  let language = null;
  let atOnce = false;
  const unused = () => {
    if (answers.length) die('#답 뒤에 #전화 가 없다');
    if (files.length) die('#첨부 뒤에 부탁 줄이 없다');
    if (atOnce) die('#바로 뒤에 부탁 줄이 없다');
  };
  for (const [n, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line) continue;
    if (!line.startsWith('#')) {
      const said = { say: line, files, language };
      if (atOnce) blocks.at(-1).lines.at(-1).more.push(said);
      else blocks.at(-1).lines.push({ ...said, more: [] });
      atOnce = false;
      files = [];
    } else {
      const action = line.slice(1).trim().replace(/\s+/g, ' ');
      if (action.startsWith(ANSWER)) {
        answers.push(action.slice(ANSWER.length));
        continue;
      }
      const bad = (why) => die(`${n + 1}번째 줄: ${why}`);
      if (action === AT_ONCE) {
        if (!blocks.at(-1).lines.at(-1)?.say) bad('#바로 앞에 부탁 줄이 없다');
        atOnce = true;
        continue;
      }
      if (action.startsWith(LANGUAGE)) {
        language = action.slice(LANGUAGE.length);
        if (!LANGUAGES.includes(language)) bad(`#언어 ${LANGUAGES.join('|')} 로 적는다`);
        continue;
      }
      if (action.startsWith(ATTACH)) {
        for (const path of action.slice(ATTACH.length).split(',').map((p) => p.trim()).filter(Boolean)) {
          try {
            files.push({ name: basename(path), bytes: readFileSync(path) });
          } catch {
            bad(`첨부할 파일을 읽지 못한다: ${path}`);
          }
        }
        continue;
      }
      if (action.startsWith(MAIL) || action === PULL_MAIL) {
        if (!useGoogle) bad('#메일·#당기기 는 --google 과 함께 쓴다');
        if (action === PULL_MAIL) blocks.at(-1).lines.push({ pull: true, language });
        else {
          try {
            blocks.at(-1).lines.push({ mail: JSON.parse(readFileSync(action.slice(MAIL.length), 'utf8')), language });
          } catch {
            bad(`메일 파일을 읽지 못한다: ${action.slice(MAIL.length)}`);
          }
        }
        continue;
      }
      if (action.startsWith(CONTACT)) {
        const [, name, number, label = '휴대전화'] = /^(.+?) (\+?[\d-]+)(?: (휴대전화|회사|집))?$/.exec(action.slice(CONTACT.length)) ?? [];
        if (!name) bad('#연락처 <이름> <번호>[ 휴대전화|회사|집] 로 적는다');
        if (!FAKE_NUMBER.test(number)) bad('스테이징의 가짜 번호(02-0000-00xx)만 받는다');
        blocks.at(-1).lines.push({ contact: { name, number, label }, language });
        continue;
      }
      const script = action.startsWith(CALL) && PHONE_SCRIPTS[action.slice(CALL.length)];
      if (!script && !ACTIONS.includes(action)) die(`${n + 1}번째 줄: 모르는 동작이다(${[...ACTIONS, ...Object.keys(PHONE_SCRIPTS).map((s) => CALL + s), `${ANSWER}<글>`, `${ATTACH}<경로>`, `${CONTACT}<이름> <번호>`, `${MAIL}<경로>`, PULL_MAIL, `${LANGUAGE}<${LANGUAGES.join('|')}>`, AT_ONCE].map((a) => `#${a}`).join(', ')})`);
      if (action === '새 계정') {
        unused();
        blocks.push({ fresh: true, lines: [] });
      } else if (script) {
        blocks.at(-1).lines.push({ action, script, answers, language });
        answers = [];
      } else blocks.at(-1).lines.push({ action, language });
    }
  }
  unused();
  return blocks.filter((b) => b.lines.length);
}
const blocks = blocksOf(readFileSync(file, 'utf8'));
const run = Date.now().toString(36);

/** 모든 묶음을 멈춘다(상한·속도 제한·Ctrl-C). 정리는 그래도 돈다. */
const stop = new AbortController();
let stopped = null;
function halt(why) {
  if (stopped) return;
  stopped = why;
  console.log(`멈춤: ${why}`);
  stop.abort();
}
process.once('SIGINT', () => halt('사용자가 끊었다'));
let failed = false;

const limited = (e) => / 429( |$)/.test(e.message);

/** 다음 분까지(채팅 한도는 분 단위 창이다). */
const nextMinute = () =>
  new Promise((resolve) => {
    const done = () => (clearTimeout(timer), resolve());
    const timer = setTimeout(done, 60_000 - (Date.now() % 60_000) + 500);
    stop.signal.addEventListener('abort', done, { once: true });
  });

async function lists(c) {
  // 연결·자동화를 끈 배포에는 그 경로가 없다.
  const get = (path, key) => c.call('GET', path).then((r) => r[key], (e) => (/ 404 /.test(e.message) ? [] : Promise.reject(e)));
  const [automations, schedules] = await Promise.all([get('/v1/automations', 'automations'), get('/v1/schedules', 'schedules')]);
  return [...schedules.map((s) => ({ ...s, path: `/v1/schedules/${s.id}`, label: `[예약] ${s.title} · ${s.state}${s.nextAt ? ` · 다음 ${new Date(s.nextAt).toLocaleString('ko-KR')}` : ''}` })), ...automations.map((a) => ({ ...a, path: `/v1/automations/${a.id}`, label: `[자동화] ${a.title} · ${a.condition} · ${a.state}` }))];
}

const listText = (items) => (items.length ? items.map((i) => `  ${i.label}`).join('\n') : '  (없음)');

/** 통화별 요약 줄. */
const summary = [];
const sec = (ms) => (ms / 1000).toFixed(1);
/** 상대 말이 저장된 때부터 다음 피클 말이 저장된 때까지. 줄 번호 → ms. */
function turnsOf(lines) {
  const turns = new Map();
  let heardAt = null;
  for (const [i, l] of lines.entries()) {
    if (l.speaker === 'other') heardAt = Date.parse(l.createdAt);
    else if (heardAt !== null) {
      turns.set(i, Date.parse(l.createdAt) - heardAt);
      heardAt = null;
    }
  }
  return turns;
}

async function account(block, index) {
  const tag = blocks.length > 1 ? `[계정 ${index + 1}] ` : '';
  const print = (head, body = []) => console.log(mask([`${tag}${head}`, ...body].join('\n')));
  /** 이 실행이 만든 첨부·연락처. 끝날 때 지운다. */
  const made = [];
  const sub = block.fresh ? `${prefix}-${run}-${index + 1}` : `${prefix}-1`;
  const setup = () => AbortSignal.any([stop.signal, AbortSignal.timeout(LINE_MS)]);
  let c;
  let modelOn = false;

  /** 작업 카드의 지금 상태. `resumed` 는 답을 받았고 아직 이어 돌지 않은 것. */
  const tasks = new Map();
  let seen = 0;
  const track = (f) => {
    if (f.type === 'card.created' && f.payload.bundleRef.startsWith('task-card@')) tasks.set(f.payload.cardId, { status: f.payload.state.status, resumed: false });
    const task = f.type === 'card.patch' && tasks.get(f.payload.cardId);
    if (!task) return;
    const status = f.payload.ops.find((o) => o.path === '/status');
    if (status) Object.assign(task, { status: status.value, resumed: false });
    else if (task.status === 'awaiting_permission' && f.payload.ops.some((o) => o.path === '/currentLabel')) task.resumed = true;
  };
  const trackTo = (end) => {
    while (seen < end) track(c.frames[seen++]);
  };
  const busy = () => [...tasks.values()].some((t) => RUNNING.has(t.status) || t.resumed);

  /** 친 말에 딸린 일이 모두 끝날 때까지 사건으로 기다린다. `'rate_limited'` 면 받지 않은 것이다. */
  async function settle(from) {
    const waiting = [...tasks.values()].some((t) => t.status === 'awaiting_permission');
    let acked = false;
    let idle = false;
    let spoke = false;
    let moved = false;
    let looking = false;
    return c.next(from, (f, i) => {
      trackTo(i + 1);
      if (f.type === 'error' && f.payload.clientId) return f.payload.code;
      if (f.type === 'message.ack') acked = true;
      if (f.type === 'status.changed') idle = acked && f.payload.text === null;
      if (f.type === 'card.patch' && tasks.has(f.payload.cardId)) moved = true;
      if (f.type === 'message.created' && f.payload.message.role === 'pickle') {
        spoke = true;
        // 그 사이에 다른 말풍선이 먼저 올 수 있다: 찾은 결과가 올 때까지 기다린다.
        if (f.payload.message.body.text === LOOKING) looking = true;
        else if (found(f.payload.message)) looking = false;
      }
      // 허락을 기다리던 작업이 있으면 말 없이 버튼만 누른 것일 수 있다: 작업 카드가 움직일 때까지 본다.
      return idle && !looking && !busy() && (!waiting || spoke || moved) && 'done';
    }, '답');
  }

  const bubbles = (from) => c.frames.slice(from).filter((f) => f.type === 'message.created' && f.payload.message.role === 'pickle').map((f) => f.payload.message);

  async function show({ kind, body }) {
    if (kind === 'card') {
      const { state } = await c.call('GET', `/v1/cards/${body.cardId}`);
      const name = body.bundleRef.split('@')[0];
      const rows = (state.rows ?? []).map((r) => `${r.label}: ${r.value}`);
      // 번호 카드의 상태에는 번호가 없다. 앱처럼 항목을 읽는다.
      if (name === 'phone-numbers-card') {
        const { items } = await c.call('GET', `/v1/phonebook/entries?ids=${state.entryIds.join(',')}`);
        rows.push(...items.map((i) => `${i.name} ${i.numbers.map((n) => n.number).join(', ')}`));
      }
      const buttons = state.options?.map((o) => o.label) ?? (state.buttonLabel && state.status === 'open' ? [state.buttonLabel] : null);
      const said = [state.title, state.body, state.scopeText, ...rows, buttons && `단추: ${buttons.join(' / ')}`, state.currentLabel, state.statusText, state.status];
      return `  [카드 ${name}] ${said.filter(Boolean).join(' · ')}`;
    }
    const choices = kind === 'choice' ? ` (${body.options.map((o) => o.label).join(' / ')})` : '';
    return `  [${{ text: '글', choice: '고르기', file: '파일' }[kind] ?? kind}] ${String(body.text ?? body.name ?? '').replaceAll('\n', '\n      ')}${choices}`;
  }

  /** 웹 지켜보기의 첫 확인 말풍선은 차례가 끝난 뒤에 따로 온다. */
  async function firstChecks(from) {
    const made = bubbles(from).filter((m) => m.body.automationCard === 'made');
    if (!made.length) return;
    const web = (await lists(c)).filter((a) => a.triggerType === 'web' && a.state === 'on' && made.some((m) => m.body.automationId === a.id));
    for (const { id } of web) await c.next(from, (f) => f.type === 'message.created' && f.payload.message.body.automationId === id && !f.payload.message.body.automationCard, '첫 확인 말풍선');
  }

  async function upload(files) {
    const attached = [];
    for (const { name, bytes } of files) {
      c.extend(setup());
      const { id } = await c.upload(name, bytes);
      made.push(`/v1/artifacts/${id}`);
      attached.push(id);
    }
    return attached;
  }

  /** `#바로` 로 이은 말: 답을 기다리지 않고 보내고, 모두 끝나면 저장된 순서로 찍는다. */
  async function sayTogether(lines) {
    const startedAt = Date.now();
    let from = 0;
    let first = null;
    let late = null;
    for (const [i, { say: line, files, language }] of lines.entries()) {
      if (i > 0) await new Promise((r) => setTimeout(r, GAP_MS));
      await c.speak(language);
      const attached = await upload(files);
      c.extend(setup());
      trackTo(c.frames.length);
      from = c.say(line, attached);
      first ??= from;
    }
    try {
      const result = await settle(from);
      if (result !== 'done') throw new Error(`말이 거절됐다: ${result}`);
      // 앞 말의 차례가 끝난 뒤 뒤 말의 차례가 이어 돌 수 있다.
      for (;;) {
        const seen = c.frames.length;
        await new Promise((r) => setTimeout(r, QUIET_MS));
        trackTo(c.frames.length);
        const last = c.frames.findLastIndex((f) => f.type === 'status.changed');
        const thinking = last >= from && c.frames[last].payload.text !== null;
        if (!thinking && !busy() && !c.frames.slice(seen).some((f) => f.type === 'status.changed' || f.type === 'message.created')) break;
        c.extend(setup());
        if (thinking) await c.next(last, (f, i) => (trackTo(i + 1), f.type === 'status.changed' && f.payload.text === null), '답');
      }
      await firstChecks(first);
    } catch (e) {
      if (stopped) return;
      if (!e.message.startsWith('시간 안에')) throw e;
      late = e.message;
      failed = true;
    }
    c.extend(setup());
    const { messages } = await c.call('GET', '/v1/messages?limit=100');
    const stored = messages.toSorted((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    const start = stored.findLastIndex((m) => m.role === 'user' && m.body.text === lines[0].say);
    const out = [];
    for (const m of start < 0 ? [] : stored.slice(start)) out.push(m.role === 'user' ? `> ${m.body.text ?? ''}` : await show(m));
    print(`#바로 ${lines.length}마디`, [...out, ...(late ? [`  ${late}`] : []), `  (${((Date.now() - startedAt) / 1000).toFixed(1)}초)`]);
    if (real && bubbles(first).some((m) => m.body.system && String(m.body.text).startsWith(TURN_UNAVAILABLE_TEXT))) halt('진짜 모델이 답하지 못한다. 하루 모델 호출 상한에 걸렸거나 모델 다리를 쓸 수 없다');
  }

  async function sayLine({ say: line, files }) {
    const attached = await upload(files);
    const startedAt = Date.now();
    let from;
    let late = null;
    for (;;) {
      c.extend(setup());
      trackTo(c.frames.length);
      from = c.say(line, attached);
      try {
        const result = await settle(from);
        if (result === 'done') {
          await firstChecks(from);
          break;
        }
        if (result !== 'rate_limited') throw new Error(`말이 거절됐다: ${result}`);
        print('  분당 채팅 한도에 걸려 다음 분에 다시 보낸다');
        await nextMinute();
        if (stopped) return;
      } catch (e) {
        if (stopped) return;
        if (!e.message.startsWith('시간 안에')) throw e;
        late = e.message;
        failed = true;
        break;
      }
    }
    c.extend(setup());
    const said = bubbles(from);
    const out = [];
    for (const m of said) out.push(await show(m));
    print(`> ${line}`, [...files.map((f) => `  [첨부] ${f.name}`), ...out, ...(late ? [`  ${late}`] : []), `  (${((Date.now() - startedAt) / 1000).toFixed(1)}초)`]);
    if (real && said.some((m) => m.body.system && String(m.body.text).startsWith(TURN_UNAVAILABLE_TEXT))) halt('진짜 모델이 답하지 못한다. 하루 모델 호출 상한에 걸렸거나 모델 다리를 쓸 수 없다');
  }

  const pushes = (from) => c.frames.slice(from).filter((f) => f.type === 'push').map((f) => `  [알림 ${f.payload.data.type}] ${f.payload.data.title ?? ''}`);
  /** 가짜 Google 의 주소. `--google` 로 연결했을 때. */
  let googleOrigin = null;
  let watched = false;

  async function addMail(mail) {
    c.extend(setup());
    // 첫 확인은 위치만 잡는다. 그 뒤에 넣은 메일부터 본다.
    if (!watched) await watching(c, setup());
    watched = true;
    await sendMail(googleOrigin, setup(), `${sub}@example.com`, mail);
    print(`#메일 ${mail.subject}`);
  }

  async function pullMail() {
    const startedAt = Date.now();
    const from = c.frames.length;
    c.extend(AbortSignal.any([stop.signal, AbortSignal.timeout(PROACTIVE_MS)]));
    await pullCheck(c);
    try {
      await c.next(from, (f) => f.type === 'push' && f.payload.data.type === 'suggestion', '제안 알림');
    } catch (e) {
      if (stopped) return;
      if (!e.message.startsWith('시간 안에')) throw e;
    }
    c.extend(setup());
    const out = [];
    for (const m of bubbles(from)) out.push(await show(m));
    const got = [...out, ...pushes(from)];
    print('#당기기 메일', [...(got.length ? got : ['  (말 없음)']), `  (${((Date.now() - startedAt) / 1000).toFixed(1)}초)`]);
  }

  /** 이미 건 전화 카드. */
  const dialed = new Set();

  /** 마지막 전화 카드를 승인하고, 오간 말과 결과를 찍는다. 연습 전화는 받아 대본까지 고른다(소리를 낼 마이크는 없다). */
  async function phoneCall(action, script, answers) {
    const startedAt = Date.now();
    const made = c.frames.filter((f) => f.type === 'card.created' && f.payload.bundleRef.startsWith('phone-call-card@') && !dialed.has(f.payload.cardId)).at(-1);
    if (!made) {
      failed = true;
      return print(`#${action}: 승인할 연습 전화 카드가 없다`);
    }
    const { cardId } = made.payload;
    dialed.add(cardId);
    const { ear, join, loadRtc, within } = await import('./call.mjs');
    // 연결까지와 결과까지의 시간 한도는 따로 센다.
    let phase = '연결 대기';
    const deadline = (ms) => AbortSignal.any([stop.signal, AbortSignal.timeout(ms)]);
    c.extend(deadline(CONNECT_MS));
    let id = null;
    let room = null;
    let result = null;
    const out = [];
    const left = [...answers];
    const sending = [];
    let chatFrom = null;
    /** 통화 중 물음에 다음 `#답` 을 보낸다. 카드의 단추와 같은 글이면 단추로, 아니면 채팅으로. */
    const onQuestion = ({ type, payload }) => {
      if (type !== 'card.created' || !payload.bundleRef.startsWith('phone-question-card@') || payload.state.phoneCallId !== id) return;
      const { questionId, question, agree } = payload.state;
      out.push(`  물음: ${question.replaceAll('\n', '\n      ')}`);
      const text = left.shift();
      if (text === undefined) return;
      const button = agree && text === PHONE_AGREE_ANSWER;
      out.push(`  답(${button ? '단추' : '채팅'}): ${text}`);
      if (!button) {
        const at = c.say(text);
        chatFrom ??= at;
      } else
        sending.push(
          c.call('POST', `/v1/phone-calls/${id}/answer`, { questionId, text }).catch((e) => {
            failed = true;
            out.push(`  답 안 됨: ${e.message}`);
          }),
        );
    };
    const changed = (from, status) =>
      within(
        '서버',
        c.next(from, (f) => f.type === 'phone.changed' && (!id || f.payload.phoneCallId === id) && [status, 'failed', 'cancelled'].includes(f.payload.status) && f.payload, status),
        `전화 ${status}`,
        CONNECT_MS,
      ).then((found) => {
        if (found.status !== status) throw new Error(`전화가 ${found.status} 가 됐다(${status} 전)`);
        return found;
      });
    try {
      // `@3` 은 실제 전화의 카드다.
      const realLine = made.payload.bundleRef === 'phone-call-card@3';
      const { state } = await c.call('GET', `/v1/cards/${cardId}`);
      let from = c.frames.length;
      await c.call('POST', `/v1/actions/${state.actionId}/approve`, { version: state.version, ...(realLine ? { cardVersion: 3, shareNumber: false, when: state.when === 'morning' ? 'nightNow' : 'now' } : {}) });
      id = (await changed(from, 'queued')).phoneCallId;
      // 실제 전화선은 상대(스테이징은 가짜 상대)가 받는다. 대본은 연습 전화에만 있다.
      if (!realLine) {
        await changed(from, 'calling');
        const { url, token } = await c.call('POST', `/v1/phone-calls/${id}/pick-up`);
        const rtc = await loadRtc();
        room = new rtc.Room();
        const heard = ear();
        await join({ rtc, room, heard, url, token, signal: deadline(CONNECT_MS) });
        phase = '결과 대기';
        c.extend(deadline(LINE_MS));
        await within('음성 에이전트·합성', heard.enough(), '첫 인사 소리', LINE_MS);
        from = c.frames.length;
        await c.call('POST', `/v1/phone-calls/${id}/script`, { script });
      }
      phase = '결과 대기';
      c.extend(deadline(LINE_MS));
      const ended = (f) => {
        onQuestion(f);
        return f.type === 'message.created' && f.payload.message.body.fromCall === id && f.payload.message;
      };
      result = await within('통화', c.next(from, ended, '결과 말풍선'), '결과 말풍선', LINE_MS);
    } catch (e) {
      failed = true;
      out.push(`  안 됨(${phase}): ${e.message}`);
    }
    // 어디서 끊겼든 그때까지 오간 말은 찍는다.
    c.extend(AbortSignal.timeout(30_000));
    await Promise.all(sending);
    if (chatFrom !== null) for (const m of bubbles(chatFrom)) if (m.kind === 'text' && !m.body.fromCall) out.push(await show(m));
    if (left.length) out.push(`  쓰지 않은 #답: ${left.join(' / ')}`);
    if (id) {
      try {
        if (!result) await c.call('POST', `/v1/phone-calls/${id}/end`);
        const { phoneCall: call, lines } = await c.call('GET', `/v1/phone-calls/${id}`);
        const turns = turnsOf(lines);
        out.push(...lines.map((l, i) => `  ${l.speaker === 'pickle' ? '피클' : '상대'}: ${l.text}${turns.has(i) ? ` (${sec(turns.get(i))}초)` : ''}`), `  상태: ${call.status}${call.result ? ` · ${JSON.stringify(call.result)}` : ''}`);
        // 건 때부터 끝난 때까지. 끝난 사건이 없으면 마지막 말까지.
        const over = c.frames.find((f) => f.type === 'phone.changed' && f.payload.phoneCallId === id && CALL_ENDED.has(f.payload.status));
        const start = call.calledAt ?? lines[0]?.createdAt;
        const end = over?.ts ?? lines.at(-1)?.createdAt;
        const total = start && end ? `${sec(new Date(end) - new Date(start))}초` : '-';
        const { outcome = '-', agreed = '-' } = call.result ?? {};
        const took = [...turns.values()];
        out.push(`  통화 ${total} · outcome ${outcome} · agreed ${agreed}`);
        summary.push([`${tag}${action.slice(CALL.length)}`, call.status, outcome, agreed, total, took.length ? `${sec(took.reduce((a, b) => a + b, 0) / took.length)}/${sec(Math.max(...took))}초` : '-']);
      } catch (e) {
        failed = true;
        out.push(`  전화 기록을 읽지 못했다: ${e.message}`);
      }
    }
    if (result) out.push(await show(result));
    await room?.disconnect().catch(() => {});
    print(`#${action}`, [...out, `  (${((Date.now() - startedAt) / 1000).toFixed(1)}초)`]);
  }

  /** 만든 차례대로의 id. 「마지막」이 가리키는 것. */
  const order = [];
  const refresh = async () => {
    const items = await lists(c);
    for (const { id } of items) if (!order.includes(id)) order.push(id);
    return items;
  };

  async function addContact({ name, number, label }) {
    c.extend(setup());
    const { id } = await c.call('POST', '/v1/phonebook/entries', { name, numbers: [{ number, label: LABELS[label] }], region: 'KR' });
    made.push(`/v1/phonebook/entries/${id}`);
    print(`#연락처 ${name} ${number} ${label}`);
  }

  async function library() {
    const items = [];
    let cursor = null;
    do {
      const page = await c.call('GET', `/v1/artifacts?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      items.push(...page.items);
      cursor = page.next;
    } while (cursor);
    const media = (a) => /^(image|video|audio)\//.test(a.mime);
    const names = (list) => list.map((a) => a.name).join(', ') || '(없음)';
    print('#보관함', [`  아티팩트: ${names(items.filter((a) => !media(a)))}`, `  미디어: ${names(items.filter(media))}`]);
  }

  async function act(action) {
    c.extend(setup());
    if (action === '보관함') return library();
    const items = await refresh();
    if (action === '목록') return print('#목록', [listText(items)]);
    if (action === '지우기 전부') {
      for (const i of items) await c.call('DELETE', i.path);
      return print(`#지우기 전부: ${items.length}개`);
    }
    const last = order.map((id) => items.find((i) => i.id === id)).filter(Boolean).at(-1);
    if (!last) return print(`#${action}: 없음`);
    if (action === '지우기 마지막') await c.call('DELETE', last.path);
    else await c.call('PATCH', last.path, { version: last.version, state: 'paused' });
    print(`#${action}: ${last.label}`);
  }

  async function clear() {
    for (const i of await lists(c)) await c.call('DELETE', i.path);
    await c.call('DELETE', '/v1/memories');
    await disconnect(c);
  }

  /** 하나가 안 돼도 나머지는 한다. */
  async function cleanup() {
    c.extend(AbortSignal.timeout(60_000));
    const tried = async (what, work) => {
      try {
        await work();
      } catch (e) {
        failed = true;
        print(`정리 못 함(${what}): ${e.message}`);
      }
    };
    await tried('모델 끄기', async () => modelOn && setRealModel(c.call, 'off'));
    await tried('남은 작업', async () => {
      trackTo(c.frames.length);
      const left = () => [...tasks.values()].some((t) => !ENDED.has(t.status));
      if (!left()) return;
      const from = c.say('전부 취소해');
      await c.next(from, (_f, i) => (trackTo(i + 1), !left()), '작업 그만두기');
    });
    await tried('만든 것 지우기', clear);
    await tried('첨부·연락처 지우기', async () => {
      // 말 가운데 피클이 이미 지운 것은 지나친다.
      for (const path of made.splice(0)) await c.call('DELETE', path).catch((e) => (/ 404 /.test(e.message) ? null : Promise.reject(e)));
    });
    await tried('접근 끄기', () => c.vault.off());
  }

  try {
    c = await createClient({ api, sub, invites, signal: setup(), language: block.lines[0].language });
    // 앞 실행이 남긴 것이 있으면 지우고 시작한다.
    await clear();
    if (model) {
      await setRealModel(c.call, model);
      modelOn = real;
    }
    if (useGoogle) {
      // 연결은 암호화 키가 있어야 받는다(없으면 409 key_required).
      await c.vault.open();
      googleOrigin = await google(c, { api, signal: setup(), account: `${sub}@example.com` });
    }
    for (const line of block.lines) {
      if (stopped) break;
      await c.speak(line.language);
      if (line.say) await (line.more.length ? sayTogether([line, ...line.more]) : sayLine(line));
      else if (line.mail) await addMail(line.mail);
      else if (line.pull) await pullMail();
      else if (line.contact) await addContact(line.contact);
      else if (line.script) await phoneCall(line.action, line.script, line.answers);
      else await act(line.action);
      await refresh();
    }
    if (!stopped) {
      c.extend(setup());
      print('끝 목록', [listText(await lists(c))]);
    }
  } catch (e) {
    failed = true;
    if (!c && limited(e)) halt('로그인·가입 속도 제한에 걸렸다(429). 잠시 뒤에 다시 돌린다');
    else if (!stopped) print(`안 됨: ${e.message}`);
  } finally {
    if (c) {
      await cleanup();
      c.close();
      // `#새 계정` 묶음의 계정은 이번 실행에만 쓴다.
      if (block.fresh) await removeAccount({ api, sub, signal: AbortSignal.timeout(30_000), language: block.lines[0].language });
    }
  }
}

const queue = blocks.map((block, index) => () => account(block, index));
await Promise.all(
  Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
    while (queue.length && !stopped) await queue.shift()();
  }),
);
if (summary.length) console.log(['통화 요약', ...[['대본', '상태', 'outcome', 'agreed', '통화', '차례(평균/최대)'], ...summary].map((row) => `  ${row.join(' | ')}`)].join('\n'));
// 통화를 했으면 네이티브 모듈을 내리고 끝낸다.
if (blocks.some((b) => b.lines.some((l) => l.script))) await (await import('./call.mjs')).disposeRtc();
process.exit(failed || stopped ? 1 : 0);
