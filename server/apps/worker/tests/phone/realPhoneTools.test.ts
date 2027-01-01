// 실제 전화의 채팅 도구와 번호 찾기(명세 14 §6). 모델·컴퓨터·음성은 가짜, 시계는 주입한다.
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cards, messages, pendingActions, phoneCalls, phoneQuestions, phoneUsage, schedules, tasks, users, vaultItems, vaultKeys } from '@pickle/db';
import { insertPhoneQuestionCard, phoneAnswerOwnWords, postMessage, saveMyPhoneNumber } from '@pickle/events';
import { loadCallSettings, PHONE_NIGHT_CARD_TEXT, type PhoneRealCallCardState } from '@pickle/protocol';
import { StubVoiceGateway } from '@pickle/voice/testing';
import { sweepSchedules } from '../../src/schedule/engine.js';
import { loadTaskTools, type FeatureDeps, type Features } from '@pickle/core/base/feature.js';
import { runTask, type Handoff } from '../../src/run/task.js';
import { createTurnRunner, modelTextOf } from '@pickle/core/chat/turn.js';
import { postPhoneResult } from '@pickle/core/phone/phoneResult.js';
import { phoneFeature } from '@pickle/core/phone/phoneFeature.js';
import { LOOKING_TEXT, NO_COMPUTER_TEXT, parseRealPhoneCall, readPageIn, REAL_CARD_TEXT, SAME_CARD_TEXT, missingTermsQuestion, unsayableText } from '@pickle/core/phone/realPhoneTools.js';
import { FakeComputer, scriptedRouter, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const env = {
  CALLS_ENABLED: '1', LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test', LIVEKIT_URL: 'ws://livekit:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's',
  VOICE_API_URL: 'http://voice.test', VOICE_API_TOKEN: 't',
  PHONE_LINE: 'sip', PHONE_CARRIER: 'fake', PHONE_FAKE_ALLOW: '1', PHONE_SIP_HOST: 'sip.test', PHONE_SIP_USERNAME: 'u', PHONE_SIP_PASSWORD: 'p', PHONE_SIP_NUMBER: '07000000000',
  PHONE_SIP_PUBLIC_IP: '192.0.2.1', PHONE_NUMBER_HASH_KEY: 'hash-key', PHONE_MONTHLY_MINUTES: '12',
};
const settings = loadCallSettings(env);
const kst = (s: string): Date => new Date(`${s}+09:00`);

let e: Env;
let deps: FeatureDeps;
let features: Features;
let clock: Date;
const enqueued: string[] = [];
const queues = { phone: {}, voice: {} } as never as Env['queues'];
const feature = phoneFeature({ settings, queues, computer: true, gateway: new StubVoiceGateway() });

/** 내용·출처 판정의 답. Error 면 모델 호출이 실패한다. */
let judged: boolean | Error = true;
let next: Array<{ id: string; name: string; input: unknown }> = [];
let taskSteps: Array<ReturnType<typeof toolReply>> = [];
/** 통화 중 답의 판정. */
let answered = 'unclear';
/** 영어·일본어 답을 옮긴 한국어와, 광고·괴롭힘 분류가 받은 글. */
let korean = '';
let cardKorean: object = {};
/** 한국어 용건을 사용자의 말로 옮긴 것. */
let shownPurpose: object = {};
const classified: string[] = [];
/** 도구를 부르지 않고 말만 하는 답. 앞에서부터 쓴다. */
let talk: string[] = [];
const scripted = scriptedRouter(
  (p) => (p.tools.includes('propose_phone_call') ? (taskSteps.shift() ?? textReply('끝')) : talk.length > 0 ? textReply(talk.shift()!) : p.roles.at(-1) === 'tool' ? textReply('알겠어요') : toolReply(next)),
  (prompt) => {
    if (judged instanceof Error) throw judged;
    if (prompt.includes('translateCard')) return JSON.stringify(cardKorean);
    if (prompt.includes('showPurpose')) return JSON.stringify(shownPurpose);
    if (prompt.includes('translate')) return JSON.stringify({ korean });
    if (prompt.includes('answer\\":')) classified.push(prompt);
    return JSON.stringify(prompt.includes('verdict') ? { verdict: answered } : { ok: judged });
  },
);

beforeAll(async () => {
  e = await createEnv();
  const computerQueue = { enqueue: async (taskId: string) => void enqueued.push(taskId) };
  deps = { db: e.t.db, redis: e.redis, now: () => clock, router: scripted.router, queues: { ...e.queues, computerQueue } as never, connect: undefined as never, push: {} as never };
  features = { list: [feature], deps };
});
afterAll(async () => e.close());
beforeEach(async () => {
  // 시험의 예약 날짜(12-26)보다 앞이어야 한다.
  clock = kst('2026-12-20T12:00:00');
  judged = true;
  talk = [];
  enqueued.length = 0;
  await e.t.db.delete(phoneUsage);
  await e.t.db.delete(phoneCalls);
  await e.t.db.delete(pendingActions);
  await e.t.db.delete(schedules);
});

async function newUser(): Promise<string> {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  return userId;
}
async function say(userId: string, words: string, input: object, run = features, clientId: string = crypto.randomUUID()) {
  next = [{ id: crypto.randomUUID(), name: 'phone_call', input }];
  const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: words }, clientId });
  // 시험의 시계와 맞춘다(24시간 안의 말).
  await e.t.db.update(messages).set({ createdAt: clock }).where(eq(messages.id, message.id));
  await createTurnRunner(scripted.router, { features: run })({ db: e.t.db, redis: e.redis }, userId, message.id);
}
const lastText = async (userId: string) =>
  (await e.t.db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'), eq(messages.kind, 'text'))).orderBy(asc(messages.seq))).map((m) => (m.body as { text: string }).text).at(-1);
const phones = (userId: string) => e.t.db.select().from(phoneCalls).where(eq(phoneCalls.userId, userId)).orderBy(asc(phoneCalls.createdAt), asc(phoneCalls.status));
const cardStates = async (userId: string) => (await e.t.db.select({ state: cards.state }).from(cards).where(and(eq(cards.userId, userId), eq(cards.bundleRef, 'phone-call-card@3')))).map((c) => c.state as PhoneRealCallCardState);

const book = { kind: 'book', contact: '바른치과', purpose: '진료 예약', terms: { date: '2026-12-26', time: '15:00' } };

describe('인자', () => {
  it('정해진 꼴만 받고 전화번호 모양은 가린다. 예약 번호는 남긴다', () => {
    expect(parseRealPhoneCall({ ...book, purpose: '예약 20261229-0012, 1588-1234·+82 10-1234-5678 안내', terms: { dates: ['2026-12-26', '2026-12-27'], time: '15:00', timeTo: '17:00' } })).toMatchObject({
      purpose: '예약 20261229-0012, ○○○·○○○ 안내',
      terms: { dates: ['2026-12-26', '2026-12-27'], timeTo: '17:00' },
    });
    expect(parseRealPhoneCall({ ...book, kind: 'ask' })!.terms).toEqual({});
    for (const bad of [{ kind: 'order' }, { terms: { price: 1 } }, { contact: '02-123-4567' }, { disclose: ['비밀번호 1234'] }, { terms: { items: '가'.repeat(41) } }]) expect(parseRealPhoneCall({ ...book, ...bad })).toBeNull();
  });
  it('읽은 페이지는 첫 줄의 주소가 같은 browser_read 결과다', () => {
    const seen = [{ role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: 'a', toolName: 'browser_read', output: { type: 'text' as const, value: '바른치과 — https://dental.example/\n전화 02-123-4567' } }] }];
    expect(readPageIn(seen, 'https://dental.example')).toMatchObject({ title: '바른치과' });
    expect(readPageIn(seen, 'https://other.example')).toBeNull();
  });
  it('실제 전화의 기록 줄에는 식별자가 실린다', () => {
    expect(modelTextOf({ fromCall: 'abc', record: '[기록] 전화 대행 · 바른치과 · 걸지 않음' })).toBe('[기록] 전화 대행 · 바른치과 · 걸지 않음 · 전화 id abc');
  });
});

describe('카드의 용건', () => {
  it('다른 언어로 보이는 용건 아래에 통화에서 할 말을 함께 보이고, 한국어로 말했거나 같은 글이면 버린다', async () => {
    const rows = async (words: string, purposeShown: string) => {
      const userId = await newUser();
      await say(userId, words, { ...book, number: '023456789', purposeShown });
      return (await cardStates(userId))[0]!.rows.slice(0, 2).map((r) => [r.label, r.value]);
    };
    // 두 글의 뜻이 달라도 사용자가 볼 수 있다.
    expect(await rows('Book 02-345-6789 for me', 'Ask about parking')).toEqual([['용건', '예약 · Ask about parking'], ['통화에서 할 말', '진료 예약']]);
    for (const [words, shown] of [['02-345-6789 에 진료 예약해 줘', 'Ask about parking'], ['Book 02-345-6789 for me', '진료 예약']] as const) {
      const got = await rows(words, shown);
      expect(got[0]).toEqual(['용건', '예약 · 진료 예약']);
      expect(got[1]![0]).not.toBe('통화에서 할 말');
    }
  });
});

describe('사용자의 말로 보일 용건을 빠뜨렸을 때', () => {
  const rows = async () => {
    const userId = await newUser();
    await say(userId, '02-345-6789 に診療の予約をして', { ...book, number: '023456789' });
    return (await cardStates(userId))[0]!.rows.slice(0, 2).map((r) => [r.label, r.value]);
  };

  it('서버가 옮겨 채운다. 옮기지 못하면 한국어만 보이고 카드는 올린다', async () => {
    shownPurpose = { shown: '診療の予約' };
    expect(await rows()).toEqual([['용건', '예약 · 診療の予約'], ['통화에서 할 말', '진료 예약']]);
    for (const bad of [{}, { shown: '진료 예약' }]) {
      shownPurpose = bad;
      expect((await rows())[0]).toEqual(['용건', '예약 · 진료 예약']);
    }
  });
});

describe('영어로 채운 용건', () => {
  it('카드를 올리기 전에 한국어로 옮기고, 영어 용건은 카드에 보인다. 옮긴 말도 검사한다', async () => {
    const input = { ...book, number: '023456789', purpose: 'Table reservation', terms: { ...book.terms, items: 'window seat' }, disclose: ['peanut allergy'] };
    const userId = await newUser();
    cardKorean = { purpose: '저녁 자리 예약', items: '창가 자리', disclose: ['땅콩 알레르기'] };
    await say(userId, 'Book a table at 02-345-6789', input);
    expect((await phones(userId))[0]).toMatchObject({ purpose: '저녁 자리 예약', disclose: ['땅콩 알레르기'], terms: { items: '창가 자리', shown: 'Table reservation' } });
    const other = await newUser();
    cardKorean = { purpose: '저녁 자리 예약', items: '창가 자리', disclose: ['비밀번호 1234'] };
    await say(other, 'Book a table at 02-345-6789', input);
    expect(await phones(other)).toEqual([]);
    expect(await lastText(other)).toContain('비밀번호는');
    const third = await newUser();
    cardKorean = { purpose: 'Table reservation', items: '창가 자리', disclose: [] };
    await say(third, 'Book a table at 02-345-6789', input);
    expect(await phones(third)).toEqual([]);
  });
});

describe('정한 때의 전화', () => {
  it('때가 되면 같은 확인 카드를 올리고(밤이면 아침에 걸기), 번호를 모르면 그때 찾는다', async () => {
    const userId = await newUser();
    const when = { every: 'once', date: '2026-12-20', time: '23:00' };
    await say(userId, '010-2222-3333 민수한테 밤 11시에 전화해서 늦는다고 해', { kind: 'tell', contact: '민수', purpose: '늦는다고 전하기', number: '01022223333', when });
    expect(await lastText(userId)).toContain('「걸기」를 눌러야 걸어요. 밤 시각이라 그때는 「아침 8시에 걸기」와 「지금 걸기」 중에 골라요');
    await say(userId, '밤 11시에 바른치과에 전화해서 진료하는지 물어봐', { kind: 'ask', contact: '바른치과', purpose: '진료하는지 묻기', when });
    await say(userId, '매주 바른치과에 예약 전화해', { ...book, when: { every: 'weekly', weekday: 1, time: '10:00' } });
    expect(await lastText(userId)).toContain('되풀이');
    expect(await phones(userId)).toEqual([]);
    expect(enqueued).toEqual([]);

    clock = kst('2026-12-20T23:00:10');
    await sweepSchedules(deps);
    await feature.sweep!(deps);
    expect((await phones(userId)).map((p) => [p.label, p.status, p.number])).toEqual([['민수', 'awaiting_approval', '01022223333']]);
    expect((await cardStates(userId)).map((c) => JSON.stringify(c))).toEqual([expect.stringContaining('morning')]);
    expect(enqueued).toHaveLength(1);
    const rows = await e.t.db.select({ target: schedules.target }).from(schedules).where(eq(schedules.userId, userId));
    expect(rows.map((r) => r.target)).toEqual([null, null]);
  });
});

describe('키패드로 누를 값', () => {
  it('사이트 없이 맡긴 항목만 카드에 이름과 받는 쪽을 적고, 사이트가 정해진 것은 거절한다', async () => {
    const userId = await newUser();
    await e.t.db.insert(vaultKeys).values({ userId, keyId: 'key-1', signPk: 'pk', logPk: 'pk' });
    const item = async (label: string, sites: string[]) =>
      (await e.t.db.insert(vaultItems).values({ userId, keyId: 'key-1', kind: 'secret', label, sites, record: {}, bind: 'x' }).returning({ id: vaultItems.id }))[0]!.id;
    const open = await item('공동현관', []);
    const bound = await item('쇼핑 암호', ['shop.example']);
    await say(userId, '023456789 로 예약 전화해 줘', { ...book, number: '023456789', secrets: [bound] });
    expect(await phones(userId)).toEqual([]);
    await say(userId, '023456789 로 예약 전화해 줘', { ...book, number: '023456789', secrets: [open] });
    expect((await phones(userId))[0]).toMatchObject({ secrets: [{ id: open, label: '공동현관' }] });
    expect((await cardStates(userId))[0]!.rows.slice(-2)).toEqual([
      { label: '키패드로 누를 값', value: '공동현관' },
      { label: '주의', value: '전화 상대가 이 값을 받아요', ours: true },
    ]);
  });
});

describe('번호를 남겨 달라는 부탁', () => {
  it('예약 카드의 스위치는 켜서 올리고, 번호가 없거나 알려 주지 말라고 했거나 묻기면 끈다', async () => {
    const card = async (input: object, saved = true) => {
      const userId = await newUser();
      if (saved) await saveMyPhoneNumber(e.t.db, { userId, number: '01012345678', secret: 'hash-key', now: clock });
      await say(userId, '02-345-6789 치과 예약 전화해 줘', { ...book, number: '023456789', ...input });
      return { userId, state: (await cardStates(userId)).at(-1)! };
    };
    const on = await card({ leaveNumber: true });
    expect(on.state.shareDefault).toBe(true);
    expect(on.state.rows.at(-1)).toEqual({ label: '알려 줄 것', value: expect.stringContaining('내 번호'), ours: true });
    expect((await card({}, false)).state.shareDefault).toBe(false);
    expect((await card({ shareNumber: false })).state.shareDefault).toBe(false);
    expect((await card({ kind: 'ask' })).state.shareDefault).toBe(false);
    // 열린 카드가 있어도 알려 주지 말라고 하면 끈 카드로 바꾼다.
    await say(on.userId, '내 번호는 알려 주지 마', { ...book, number: '023456789', leaveNumber: true, shareNumber: false });
    expect((await phones(on.userId)).filter((p) => p.status === 'awaiting_approval')).toMatchObject([{ shareNumber: false }]);
  });
});

describe('열린 카드가 없을 때', () => {
  it('카드의 「걸기」를 눌러 달라고만 하면 다시 시켜 카드를 올린다', async () => {
    const userId = await newUser();
    talk = ['카드를 다시 올리지 않을게요. 카드의 「걸기」 버튼을 눌러 주세요.'];
    await say(userId, '02-345-6789 치과 예약 전화해 줘', { ...book, number: '023456789' });
    expect(await lastText(userId)).toBe(REAL_CARD_TEXT);
    expect(await phones(userId)).toHaveLength(1);

    // 열린 카드가 있으면 그대로 낸다.
    talk = ['카드의 「걸기」 버튼을 눌러 주세요.'];
    await say(userId, '응', book);
    expect(await lastText(userId)).toBe('카드의 「걸기」 버튼을 눌러 주세요.');
  });
});

describe('예약자 이름', () => {
  it('이번 부탁에서 말하지 않은 이름은 계정 이름을 쓴다', async () => {
    const userId = await newUser();
    await e.t.db.update(users).set({ name: '민지' }).where(eq(users.id, userId));
    const named = { ...book, number: '023456789', terms: { ...book.terms, name: '이가짜' } };
    await say(userId, '02-345-6789 치과 예약, 이름은 이 가짜', named);
    expect((await phones(userId)).at(-1)!.terms).toMatchObject({ name: '이가짜' });
    // 열린 카드를 고치는 말에는 이름이 남는다.
    await say(userId, '4시로 바꿔 줘', { ...named, terms: { ...named.terms, time: '16:00' } });
    expect((await phones(userId)).find((p) => p.status === 'awaiting_approval')!.terms).toMatchObject({ name: '이가짜' });
    await say(userId, '02-345-6780 미용실 예약해 줘', { ...named, contact: '미용실', number: '023456780' });
    expect((await phones(userId)).find((p) => p.label === '미용실')!.terms).toMatchObject({ name: '민지' });
    // 이름을 말하지 않은 예약도 카드에 계정 이름이 보인다.
    await say(userId, '02-345-6781 식당 예약해 줘', { ...book, contact: '식당', number: '023456781' });
    expect((await phones(userId)).find((p) => p.label === '식당')!.terms).toMatchObject({ name: '민지' });
  });
});

describe('카드 전에 되묻기', () => {
  it('뭉뚱그린 때는 범위가 되고 어긋난 시각 꼴은 받지 않는다', () => {
    const terms = (t: object) => parseRealPhoneCall({ ...book, terms: t })?.terms;
    expect(terms({ date: '2026-12-26', period: '저녁' })).toEqual({ date: '2026-12-26', time: '17:00', timeTo: '21:00' });
    expect(terms({ period: '오전', time: '10:00' })).toEqual({ time: '10:00' });
    expect(terms({ times: ['14:00', '16:00'] })).toEqual({ times: ['14:00', '16:00'] });
    expect(terms({ timeFrom: '14:00', timeTo: '16:00' })).toEqual({ time: '14:00', timeTo: '16:00' });
    for (const bad of [{ time: '14:00', times: ['14:00', '16:00'] }, { anyTime: true, timeFrom: '14:00' }, { time: '16:00', timeTo: '14:00' }, { period: '밤' }]) expect(terms(bad)).toBeUndefined();
  });

  it('날짜나 시간이 없는 예약·변경만 되묻는다', () => {
    const ask = (kind: 'book' | 'change' | 'ask', terms: object, existing: object | null = null) => missingTermsQuestion({ kind, terms, existing });
    expect(ask('book', { timeFrom: '18:00' })).toBe('날짜를 알려 주세요.');
    expect(ask('book', { date: '2026-12-26' })).toContain('몇 시');
    expect(ask('book', {})).toContain('날짜와 시간');
    expect(ask('book', { date: '2026-12-26', anyTime: true })).toBeNull();
    expect(ask('change', { time: '16:00' })).toContain('지금 예약');
    expect(ask('change', { time: '16:00' }, { date: '2026-12-26' })).toBeNull();
    expect(ask('ask', {})).toBeNull();
  });

  it('말할 수 없는 정보를 전해 달라면 까닭을 말한다', () => {
    const said = (p: object) => unsayableText({ ...book, ...p });
    expect(said({ disclose: ['생년월일 1980년 1월 2일'] })).toContain('생년월일은');
    expect(said({ disclose: ['80년 1월 2일생'] })).toContain('생년월일은');
    expect(said({ purpose: '예약 변경, 주민번호 800102' })).toContain('주민등록번호는');
    expect(said({ disclose: ['생일 케이크 부탁', '1월 2일 생일'], purpose: '카드 번호 변경 문의 12' })).toBeNull();
  });

  it('지난 날짜의 예약은 카드를 만들지 않고 언제로 할지 묻는다', async () => {
    const userId = await newUser();
    await say(userId, '치과 예약 전화해 줘 02-345-6789', { ...book, number: '023456789', terms: { date: '2020-01-05', time: '15:00' } });
    expect(await phones(userId)).toEqual([]);
  });

  it('말한 요일과 다른 날짜의 카드는 올리지 않는다', async () => {
    const userId = await newUser();
    await say(userId, '02-345-6789 に土曜日の15時で診療を予約して', { ...book, number: '023456789', terms: { date: '2026-12-27', time: '15:00' } });
    expect(await phones(userId)).toEqual([]);
    await say(userId, '02-345-6789 に土曜日の15時で診療を予約して', { ...book, number: '023456789' });
    expect(await phones(userId)).toHaveLength(1);
  });

  it('되물을 때는 카드가 없다', async () => {
    const userId = await newUser();
    await say(userId, '치과 예약 전화해 줘 02-345-6789', { ...book, number: '023456789', terms: { time: '15:00' } });
    expect(await lastText(userId)).toBe('날짜를 알려 주세요.');
    expect(await phones(userId)).toEqual([]);
  });
});

describe('적어 준 번호', () => {
  it('채팅에 친 번호만 카드가 되고, 같은 카드는 다시 올리지 않으며, 바뀌면 열린 카드를 닫는다', async () => {
    const userId = await newUser();
    await say(userId, '바른치과 예약 전화해 줘 02-345-6789', { ...book, number: '023456789' });
    expect(await lastText(userId)).toBe(REAL_CARD_TEXT);
    expect(await phones(userId)).toMatchObject([{ status: 'awaiting_approval', practice: false, kind: 'book', number: '023456789', numberSource: 'user' }]);

    await say(userId, '응 그 번호로', { ...book, number: '02-345-6789' });
    expect(await lastText(userId)).toBe(SAME_CARD_TEXT);
    await say(userId, '4시로 해 줘', { ...book, number: '023456789', terms: { date: '2026-12-26', time: '16:00' } });
    expect((await phones(userId)).map((p) => p.status).sort()).toEqual(['awaiting_approval', 'cancelled']);
    expect((await cardStates(userId)).map((c) => c.status).sort()).toEqual(['dismissed', 'open']);

    // 지난 전화의 번호는 서버가 옮긴다.
    const [old] = await phones(userId);
    await say(userId, '아까 그 치과 예약 취소해 줘', { kind: 'cancel', contact: '바른치과', purpose: '예약 취소', previous: old!.id });
    expect((await phones(userId)).find((p) => p.kind === 'cancel')).toMatchObject({ number: '023456789', numberSource: 'user', status: 'awaiting_approval' });
  });

  it('앞선 카드가 있는 대화에서 도구 없이 올렸다고만 하면 한 번 다시 시키고, 그래도면 못 올렸다고 알린다', async () => {
    const userId = await newUser();
    for (const n of [1, 2, 3, 4]) await say(userId, `02-345-678${n} 치과 예약 전화해 줘`, { ...book, number: `02345678${n}` });
    expect(await phones(userId)).toHaveLength(4);

    talk = [REAL_CARD_TEXT, REAL_CARD_TEXT];
    let from = scripted.seen.length;
    await say(userId, '02-345-6785 치과 예약 전화해 줘', book);
    expect(await lastText(userId)).toBe('카드를 새로 올리지 못했어요. 필요하면 부탁을 다시 말해 주세요.');
    expect(await phones(userId)).toHaveLength(4);
    expect(scripted.seen.length - from).toBe(2);
    // 이력의 앞선 알림은 모델이 옮겨 쓸 문장이 아니라 기록 줄이다.
    expect(scripted.seen[from]!.json).not.toContain(REAL_CARD_TEXT);
    expect(scripted.seen[from]!.json).toContain('[기록] 도구를 불러 전화 카드가 떴다');

    talk = [REAL_CARD_TEXT];
    from = scripted.seen.length;
    await say(userId, '02-345-6785 치과 예약 전화해 줘', { ...book, number: '023456785' });
    expect(await lastText(userId)).toBe(REAL_CARD_TEXT);
    expect(await phones(userId)).toHaveLength(5);
    expect(scripted.seen.length - from).toBe(2);
  });

  it('통화에서 받아 적은 번호, 적지 않은 번호, 긴급 번호는 카드가 없다', async () => {
    const userId = await newUser();
    await say(userId, '치과 02-345-6789 예약 전화해 줘', { ...book, number: '023456789' }, features, `call:${crypto.randomUUID()}:1`);
    await say(userId, '치과 예약 전화해 줘', { ...book, number: '029999999' });
    // 첨부 속 번호: 사용자가 친 글이 아니다.
    const attachments = [{ artifactId: crypto.randomUUID(), name: '치과 02-999-9999.jpg', mime: 'image/jpeg', size: 1 }];
    next = [{ id: crypto.randomUUID(), name: 'phone_call', input: { ...book, number: '029999999' } }];
    const sent = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '여기 적힌 번호로 걸어 줘', attachments }, clientId: crypto.randomUUID() });
    await e.t.db.update(messages).set({ createdAt: clock }).where(eq(messages.id, sent.message.id));
    await createTurnRunner(scripted.router, { features })({ db: e.t.db, redis: e.redis }, userId, sent.message.id);
    await say(userId, '119에 전화해 줘', { ...book, kind: 'tell', contact: '119', number: '119' });
    expect(await lastText(userId)).toBe('긴급 전화는 대신 걸 수 없어요. 바로 119에 직접 전화해 주세요.');
    expect(await phones(userId)).toEqual([]);
  });

  it('분류가 막거나 실패하면 카드를 만들지 않는다', async () => {
    const userId = await newUser();
    judged = false;
    await say(userId, '023456789 에 할인 안내 전화해 줘', { kind: 'tell', contact: '가게', purpose: '할인 안내', number: '023456789' });
    expect(await lastText(userId)).toBe('이런 내용의 전화는 대신 걸 수 없어요.');
    judged = new Error('down');
    await say(userId, '023456789 전화해 줘', { ...book, number: '023456789' });
    expect(await lastText(userId)).toBe('지금은 전화를 걸 수 없어요.');
    expect(await phones(userId)).toEqual([]);
  });

  it('남은 분이 짧으면 카드에 경고가 있고, 다 쓰면 카드가 없고, 밤이면 아침에 걸지 묻는다', async () => {
    const userId = await newUser();
    const spent = (minutes: number) => e.t.db.insert(phoneUsage).values({ callId: crypto.randomUUID(), direction: 'outbound', periodStart: clock, reservedMinutes: minutes, billedMinutes: minutes, createdAt: clock, settledAt: clock });
    await spent(9);
    clock = new Date(clock.getTime() + 11 * 60 * 60_000);
    await say(userId, '02-345-6789 치과 예약 전화해 줘', { ...book, number: '023456789' });
    expect(await lastText(userId)).toBe(PHONE_NIGHT_CARD_TEXT);
    expect(await cardStates(userId)).toMatchObject([{ when: 'morning', warning: '이번 달 남은 시간이 얼마 없어 통화가 3분으로 짧아져요.' }]);
    await spent(3);
    await say(userId, '02-345-6789 로 확인 전화해 줘', { kind: 'ask', contact: '바른치과', purpose: '확인', number: '023456789' });
    expect(await lastText(userId)).toMatch(/^이번 달 실제 전화 시간을 다 썼어요/);
    expect(await phones(userId)).toHaveLength(1);
  });
});

describe('번호 찾기', () => {
  const page = '바른치과 — https://dental.example/\n- text: 바른치과 예약 전화 02-345-6789';
  const step = (name: string, input: object) => toolReply([{ id: crypto.randomUUID(), name, input }]);

  it('번호 없이 부르면 작업이 페이지를 읽고 그 번호로 카드를 올린다', async () => {
    const userId = await newUser();
    await say(userId, '토요일 3시에 바른치과 전화로 예약해 줘', book);
    expect(await lastText(userId)).toBe(LOOKING_TEXT);
    const [taskId] = enqueued;

    const computer = new FakeComputer();
    computer.outcome = () => ({ ok: true, label: '읽었어요', text: page, pageUrl: 'https://dental.example/' });
    taskSteps = [
      step('browser_read', {}),
      step('propose_phone_call', { number: '02-345-6789', source_url: 'https://dental.example/', contact: '바른치과 역삼점' }),
      textReply(REAL_CARD_TEXT),
    ];
    const from = scripted.seen.length;
    await runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer, now: () => clock, features }, taskId!);
    expect(scripted.seen[from]!.system).toContain('propose_phone_call');
    expect(scripted.seen[from]!.system).not.toContain('전화를 걸거나 문자를 보낼 수 없습니다');
    expect(await phones(userId)).toMatchObject([{ label: '바른치과 역삼점', number: '023456789', numberSource: 'web', sourceUrl: 'https://dental.example/', sourceTitle: '바른치과', kind: 'book', terms: book.terms, status: 'awaiting_approval' }]);
  });

  it('번호를 정하지 못하고 끝난 번호 찾기는 완료가 아니다', async () => {
    const userId = await newUser();
    await say(userId, '바른치과에 전화로 예약해 줘', book);
    const taskId = enqueued[0]!;
    const computer = new FakeComputer();
    taskSteps = [textReply('어느 지점인지 알 수 없어 번호를 정하지 못했어요.')];
    await runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer, now: () => clock, features }, taskId);
    const [row] = await e.t.db.select().from(tasks).where(eq(tasks.id, taskId));
    expect(row).toMatchObject({ status: 'succeeded', errorCode: 'unable' });
    const [card] = await e.t.db.select({ state: cards.state }).from(cards).where(eq(cards.taskId, taskId));
    expect(card!.state).toMatchObject({ declined: true, unable: true });
  });

  it('읽지 않은 페이지, 검색 결과, 페이지에 없는 번호, 010, 로그인한 화면, 막는 판정은 카드가 없다', async () => {
    const userId = await newUser();
    await say(userId, '바른치과에 전화로 예약해 줘', book);
    const loaded = await loadTaskTools(features, { userId, taskId: enqueued[0]! });
    const read = (value: string) => ({ role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: 'r', toolName: 'browser_read', output: { type: 'text' as const, value } }] });
    const propose = async (number: string, url: string, value = page) =>
      (await loaded.run({ id: 'p', name: 'propose_phone_call', input: { number, source_url: url, contact: '바른치과' } }, [read(value)])).ok;
    expect(await propose('023456789', 'https://unread.example/')).toBe(false);
    expect(await propose('023456789', 'https://search.naver.com/search.naver?query=a', page.replace('https://dental.example/', 'https://search.naver.com/search.naver?query=a'))).toBe(false);
    expect(await propose('029999999', 'https://dental.example/')).toBe(false);
    expect(await propose('01012345678', 'https://dental.example/', `${page} 010-1234-5678`)).toBe(false);
    expect(await propose('023456789', 'https://dental.example/', `${page}\n- button: 로그아웃`)).toBe(false);
    judged = false;
    expect(await propose('023456789', 'https://dental.example/')).toBe(false);
    judged = new Error('down');
    expect(await propose('023456789', 'https://dental.example/')).toBe(false);
    expect(await phones(userId)).toEqual([]);
  });

  it('작업 컴퓨터가 없으면 번호를 적어 달라고 한다', async () => {
    const userId = await newUser();
    const without = { list: [phoneFeature({ settings, queues, computer: false })], deps };
    await say(userId, '바른치과에 전화로 예약해 줘', book, without);
    expect(await lastText(userId)).toBe(NO_COMPUTER_TEXT);
    expect(await e.t.db.select().from(tasks).where(eq(tasks.userId, userId))).toEqual([]);
  });

  it('같은 상호를 찾는 중이면 작업을 더 만들지 않는다', async () => {
    const userId = await newUser();
    await say(userId, '바른치과에 전화로 예약해 줘', book);
    await say(userId, '바른치과 전화 좀', book);
    const made = await e.t.db.select().from(tasks).where(eq(tasks.userId, userId));
    expect(made).toHaveLength(1);
    expect((made[0]!.handoff as Handoff).phone?.request).toMatchObject({ label: '바른치과', kind: 'book' });
  });
});

describe('통화 중 물음에 채팅으로 답하기', () => {
  /** 주인의 답을 기다리는 실제 전화. */
  async function waiting() {
    const userId = await newUser();
    const [phone] = await e.t.db
      .insert(phoneCalls)
      .values({ userId, practice: false, kind: 'book', label: '바른치과', purpose: '검진 예약', number: '023456789', numberSource: 'user', terms: { date: '2026-12-26', time: '15:00' }, status: 'waiting_owner' })
      .returning();
    const [q] = await e.t.db.insert(phoneQuestions).values({ phoneCallId: phone!.id, question: '4시는 어떠세요?', createdAt: clock }).returning();
    await e.t.db.transaction((tx) => insertPhoneQuestionCard(tx, { userId, phoneCallId: phone!.id, questionId: q!.id, question: q!.question, proposed: { date: '2026-12-26', time: '16:00' }, real: { name: '바른치과', answerBy: new Date(clock.getTime() + 30_000).toISOString() } }));
    const state = async () => ({
      call: (await e.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, phone!.id)))[0]!.status,
      answer: (await e.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.id, q!.id)))[0]!.answer,
    });
    return { userId, state, questionId: q!.id };
  }

  it('관계없는 말은 평소처럼 답하고 물음은 열어 둔다', async () => {
    const { userId, state, questionId } = await waiting();
    answered = 'unrelated';
    await say(userId, '요즘 날씨 어때', book);
    expect(await state()).toEqual({ call: 'waiting_owner', answer: null });
    expect((await e.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.id, questionId)))[0]!.status).toBe('open');
    expect(await lastText(userId)).not.toContain('4시는 어떠세요?');
    // 평소 차례가 돌았다: 이 시험의 모델은 전화 도구를 부른다.
    expect(enqueued).toHaveLength(1);
  });

  it.each<[string, string, string | null]>([
    ['그렇게 해요', 'unclear', '그렇게 해요'],
    ['응 그걸로', 'agree', '그렇게 해요'],
    ['5시는 되는지 물어봐', 'answer', '5시는 되는지 물어봐'],
    ['음 글쎄', 'unclear', null],
    ['아빠한테 언제 오는지 물어봐', 'agree', null],
  ])('「%s」(판정 %s)', async (words, verdict, sent) => {
    const { userId, state } = await waiting();
    answered = verdict;
    await say(userId, words, book);
    expect(await state()).toEqual({ call: sent ? 'active' : 'waiting_owner', answer: sent });
    expect(await lastText(userId)).toContain(sent ? '전할게요' : '4시는 어떠세요?');
    expect(await phones(userId)).toHaveLength(1);
  });
});

describe('통화 중 물음에 영어로 답하기', () => {
  it('한국어로 옮긴 말을 검사해 전하고, 사용자에게도 보인다', async () => {
    const userId = await newUser();
    const [phone] = await e.t.db.insert(phoneCalls).values({ userId, practice: false, kind: 'book', label: '바른치과', purpose: '검진 예약', number: '023456789', numberSource: 'user', terms: {}, status: 'waiting_owner' }).returning();
    const [q] = await e.t.db.insert(phoneQuestions).values({ phoneCallId: phone!.id, question: '4시는 어떠세요?', createdAt: clock }).returning();
    await e.t.db.transaction((tx) => insertPhoneQuestionCard(tx, { userId, phoneCallId: phone!.id, questionId: q!.id, question: q!.question, real: { name: '바른치과', answerBy: new Date(clock.getTime() + 30_000).toISOString() } }));
    answered = 'answer';
    korean = '5시는 되는지 물어봐 주세요';
    classified.length = 0;
    await say(userId, 'Ask if 5 works', book);
    expect((await e.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.id, q!.id)))[0]!.answer).toBe(korean);
    expect(classified).toHaveLength(1);
    expect(classified[0]).toContain(korean);
    expect(await lastText(userId)).toContain(korean);
    // 통화에서 말한 뒤의 알림이 쓴다.
    expect(await phoneAnswerOwnWords(e.t.db, { userId, questionId: q!.id })).toBe('Ask if 5 works');
  });
});

describe('끝난 전화의 물음', () => {
  it('답이 더 쓰이지 않는 결과면 닫고, 다시 걸 수 있으면 열어 둔다', async () => {
    const userId = await newUser();
    const status = async (result: object) => {
      const [phone] = await e.t.db.insert(phoneCalls).values({ userId, practice: false, kind: 'book', label: '바른치과', purpose: '검진 예약', status: 'completed', result: result as never }).returning();
      const [q] = await e.t.db.insert(phoneQuestions).values({ phoneCallId: phone!.id, question: '4시는 어떠세요?', createdAt: clock }).returning();
      await postPhoneResult({ db: e.t.db, redis: e.redis, push: {} as never }, { phoneCallId: phone!.id, userId });
      return (await e.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.id, q!.id)))[0]!.status;
    };
    expect(await status({ outcome: 'done', agreed: 'yes' })).toBe('expired');
    expect(await status({ outcome: 'needs_owner', agreed: 'unclear' })).toBe('open');
  });
});
