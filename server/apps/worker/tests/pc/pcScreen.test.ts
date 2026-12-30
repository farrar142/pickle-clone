import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, events, pcCommands, pcs, permissionRequests, tasks, taskSteps, type PcWaitData, calls, scheduleRuns, schedules } from '@pickle/db';
import { applyPermissionAnswerTx } from '@pickle/events';
import { AgentState, AppGrants, createJudge, FakeScreen, ScreenService, ScreenSettings, TypedMemory, type ScreenElement } from '@pickle/pc-agent';
import type { AskReason, PcInput, PcToolName, ScreenCard } from '@pickle/pc-protocol';
import { FakePc, FakePcDirectory, FakePhone } from '@pickle/pc-protocol/testing';
import { recentScreens } from '../../src/base/history.js';
import type { PcDeps } from '../../src/pc/pc.js';
import { resumeTask, runTask } from '../../src/run/task.js';
import { FakeComputer, scriptedRouter, seedTask, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
const root = mkdtempSync(join(tmpdir(), 'pickle-worker-screen-'));
const directory = new FakePcDirectory();
const computer = new FakeComputer();
let handler: (p: Prompt, n: number) => unknown = () => textReply('기본');
const scripted = scriptedRouter((p, n) => handler(p, n));

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  rmSync(root, { recursive: true, force: true });
  await e.close();
});

const pc: PcDeps = { directory, userIds: ['*'], screenUserIds: ['*'], stopPollMs: 5 };
const deps = (over: Partial<PcDeps> = {}) => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer, pc: { ...pc, ...over } });

const USE = { id: 'u1', name: 'use_pc', input: {} };
const WINDOWS = { id: 's1', name: 'screen_windows', input: {} };
const PICK = { id: 's2', name: 'screen_use', input: { window: 7 } };
const AGAIN = { id: 's2b', name: 'screen_use', input: { window: 7 } };
const READ = { id: 's3', name: 'screen_read', input: {} };
const TYPE = { id: 's4', name: 'screen_type', input: { ref: 'box', text: '오늘은 못 가', mode: 'replace', effect: 'none' } };
const SEND = { id: 's5', name: 'screen_press', input: { ref: 'send', effect: 'none' } };
/** DB 어디에도 남으면 안 되는 창의 글. */
const PRIVATE = ['민지와의 대화', '어제 그 일 비밀이야', '오늘은 못 가'];

const element = (ref: string, over: Partial<ScreenElement> = {}): ScreenElement => ({ ref, type: 'Button', name: '', depth: 1, rect: [100, 200, 40, 20], enabled: true, pressable: true, ...over });

const script = (calls: Array<{ id: string; name: string; input: unknown }>) => {
  handler = (p) => {
    const next = calls.find((c) => !p.json.includes(`"${c.id}"`));
    return next ? toolReply([next]) : textReply('끝냈어요');
  };
};

/** 진짜 PC 판정에 가짜 창. */
async function start() {
  const userId = await newSettingUser(e);
  const dir = mkdtempSync(join(root, 'pc-'));
  const screen = new FakeScreen([{
    id: 7, processId: 1, processStartedAt: 1, title: PRIVATE[0]!, className: 'Chat', integrity: 'medium', minimized: false, elsewhere: false,
    program: { path: 'C:\\Apps\\chat.exe', processName: 'chat', name: '채팅', signature: 'valid', signer: 'CN=Example' },
    elements: [element('line', { type: 'Text', name: PRIVATE[1]!, pressable: false }), element('box', { type: 'Edit', name: '메시지', pressable: false, value: '' }), element('send', { name: '보내기' })],
  }]);
  const places = { pickle: 'C:\\Users\\a\\피클' } as never;
  const service = new ScreenService({ screen, grants: new AppGrants(dir), typed: new TypedMemory(dir), settings: new ScreenSettings(dir), state: new AgentState(dir), places, lookup: {} as never });
  const fake = new FakePc({ judge: createJudge({ places, lookup: {} as never, screen: (query) => service.judge(query) }), execute: service.execute });
  const phone = new FakePhone();
  const { pcId } = directory.add(userId, phone, { pc: fake, screen: true, level: 'ask_when_needed' });
  await e.t.db.insert(pcs).values({ id: pcId, userId, name: '거실', pcPublicKey: 'fake', phonePublicKey: phone.publicKey, cap: {}, version: '1.0.0', screen: true });
  const { taskId } = await seedTask(e, userId, [USE]);
  await e.t.db.update(tasks).set({ pcTask: true }).where(eq(tasks.id, taskId));
  return { userId, phone, taskId, screen, service };
}

const lastRequest = async (taskId: string) => (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)).orderBy(asc(permissionRequests.createdAt))).at(-1)!;
const asked = async (taskId: string) => ((await lastRequest(taskId)).pc as Extract<PcWaitData, { type: 'approve' }>).request;
const taskRow = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;

async function answer(userId: string, taskId: string, optionId: 'run' | 'deny') {
  const r = await lastRequest(taskId);
  await e.t.db.transaction((tx) => applyPermissionAnswerTx(tx, { userId, requestId: r.id, taskId, optionId, answerText: optionId, answeredBy: 'button', declined: optionId === 'deny', at: new Date() }, async () => null));
  return r.id;
}

async function approve(userId: string, phone: FakePhone, taskId: string) {
  const r = await lastRequest(taskId);
  const data = r.pc as Extract<PcWaitData, { type: 'approve' }>;
  const { pcId, seq, tool, input, nonce, expiresAt, folder, reasons, screen } = data.request;
  const signed = phone.approve(pcId, { taskId, seq, tool: tool as PcToolName, input: input as PcInput }, { nonce, expiresAt, folder, reasons: reasons as AskReason[], screen: screen as ScreenCard });
  await e.t.db.update(permissionRequests).set({ pc: { ...data, signature: signed.signature } }).where(eq(permissionRequests.id, r.id));
  return answer(userId, taskId, 'run');
}

/** 답이 끝난 뒤 DB 에 남은 것 전부. */
async function stored(userId: string, taskId: string): Promise<string> {
  return JSON.stringify(await Promise.all([
    e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)),
    e.t.db.select().from(cards).where(eq(cards.userId, userId)),
    e.t.db.select().from(events).where(eq(events.userId, userId)),
    e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)),
    e.t.db.select().from(tasks).where(eq(tasks.id, taskId)),
    e.t.db.select().from(pcCommands).where(eq(pcCommands.taskId, taskId)),
  ]));
}

describe('화면 도구', () => {
  it('허락 카드 → 보내기 전 카드 → 결과. 답한 뒤에는 창의 글이 DB 에 없다', async () => {
    const { userId, phone, taskId, screen } = await start();
    script([USE, WINDOWS, PICK, READ, TYPE, SEND]);
    await runTask(deps(), taskId);

    expect(await asked(taskId)).toMatchObject({ tool: 'screen_use', reasons: ['screen_app'], screen: { kind: 'app-grant', name: '채팅' } });
    expect(await lastRequest(taskId)).toMatchObject({ title: '「거실」의 채팅 창을 다뤄도 될까요?', options: [{ id: 'deny' }] });
    expect(scripted.seen.at(-1)!.tools).toEqual(expect.arrayContaining(['screen_read', 'screen_capture', 'screen_click', 'screen_scroll']));
    expect(scripted.seen.at(-1)!.system).not.toContain('키보드·마우스 입력은 하지 못합니다');

    await resumeTask(deps(), taskId, await approve(userId, phone, taskId));
    const card = await asked(taskId);
    expect(card).toMatchObject({ tool: 'screen_press', reasons: ['send'], screen: { kind: 'screen-act', windowTitle: PRIVATE[0], target: '보내기' } });
    // 답을 기다리는 동안에는 서명하는 값이 카드에 있다.
    const open = (await e.t.db.select().from(cards).where(eq(cards.requestId, (await lastRequest(taskId)).id)))[0]!;
    expect(open.state).toMatchObject({ pc: { screen: card.screen } });
    expect(screen.done.filter(([what]) => what === 'press')).toEqual([]);

    await resumeTask(deps(), taskId, await approve(userId, phone, taskId));
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', tainted: true, pcRead: true });
    expect(screen.done.filter(([what]) => what === 'press')).toEqual([['press', 7, 'send']]);
    const all = await stored(userId, taskId);
    for (const text of PRIVATE) expect(all).not.toContain(text);
    const rows = await e.t.db.select().from(pcCommands).where(eq(pcCommands.taskId, taskId)).orderBy(asc(pcCommands.seq));
    expect(rows.map((r) => [r.tool, r.program, r.outcome])).toEqual([['screen_windows', null, 'ran'], ['screen_use', '채팅', 'approved'], ['screen_read', '채팅', 'ran'], ['screen_type', '채팅', 'ran'], ['screen_press', '채팅', 'approved']]);
    const typed = (await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId))).find((s) => s.tool === 'screen_type');
    expect(typed?.input).toMatchObject({ text: '(7자)' });
  });

  it('거절한 프로그램은 그 일에서 다시 묻지 않는다', async () => {
    const { userId, taskId } = await start();
    script([USE, PICK, AGAIN]);
    await runTask(deps(), taskId);
    await resumeTask(deps(), taskId, await answer(userId, taskId, 'deny'));
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    expect(await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId))).toHaveLength(1);
  });

  it('켜지 않은 사용자에게는 화면 도구도 지침도 없다', async () => {
    const { taskId } = await start();
    script([USE, WINDOWS]);
    await runTask(deps({ screenUserIds: [] }), taskId);
    const last = scripted.seen.at(-1)!;
    expect(last.tools.filter((t) => t.startsWith('screen_'))).toEqual([]);
    expect(last.system).toContain('키보드·마우스 입력은 하지 못합니다');
    expect(last.json).toContain('알 수 없는 도구: screen_windows');
  });

  it.each(['예약 실행', '통화'])('%s에서 시작한 일에는 화면 도구가 없다', async (from) => {
    const { userId, taskId } = await start();
    if (from === '통화') {
      const [call] = await e.t.db.insert(calls).values({ userId, kind: 'user', status: 'active' }).returning();
      await e.t.db.update(tasks).set({ fromCallId: call!.id }).where(eq(tasks.id, taskId));
    } else {
      const [schedule] = await e.t.db.insert(schedules).values({ userId, kind: 'task', madeBy: 'user', title: '아침', instruction: '창 보기', rule: {} }).returning();
      const [run] = await e.t.db.insert(scheduleRuns).values({ scheduleId: schedule!.id, slot: new Date() }).returning();
      await e.t.db.update(tasks).set({ scheduleRunId: run!.id }).where(eq(tasks.id, taskId));
    }
    script([USE, WINDOWS]);
    await runTask(deps(), taskId);
    const last = scripted.seen.at(-1)!;
    expect(last.tools.filter((t) => t.startsWith('screen_'))).toEqual([]);
    expect(last.json).toContain('알 수 없는 도구: screen_windows');
  });

  it('그림을 못 보는 모델에게는 screen_capture 가 없다', async () => {
    const { taskId } = await start();
    script([USE]);
    await runTask({ ...deps(), router: { ...scripted.router, seesImages: () => false } }, taskId);
    const last = scripted.seen.at(-1)!;
    expect(last.tools).toEqual(expect.arrayContaining(['screen_read', 'screen_scroll']));
    expect(last.tools).not.toContain('screen_capture');
    expect(last.tools).not.toContain('screen_click');
  });

  it('모델에게는 최근 창 그림 두 장만 다시 싣는다', () => {
    const shot = (id: string) => ({ role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: id, toolName: 'screen_capture', output: { type: 'content' as const, value: [{ type: 'text' as const, text: id }] } }] });
    const kept = recentScreens([shot('a'), shot('b'), shot('c')]);
    expect(kept.map((m) => (m.content as Array<{ output: { type: string } }>)[0]!.output.type)).toEqual(['text', 'content', 'content']);
  });
});

describe('만지면 멈추고, 잠기면 멈춘다(명세 10 §11)', () => {
  /** 프로그램을 허락한 뒤 `before` 를 하고 잇는다: 다음 화면 요청이 글 적기다. */
  async function typing(before: (screen: FakeScreen) => void) {
    const s = await start();
    script([USE, PICK, TYPE]);
    await runTask(deps(), s.taskId);
    const approved = await approve(s.userId, s.phone, s.taskId);
    // 허락 카드의 화면 요청은 아직 대상이 없다: 잇는 첫 요청이 허락이고, 그 뒤에 멈춘다.
    const emit = s.screen.windows.bind(s.screen);
    let hooked = false;
    s.screen.windows = async () => {
      const windows = await emit();
      if (!hooked) {
        hooked = true;
        before(s.screen);
      }
      return windows;
    };
    await resumeTask(deps(), s.taskId, approved);
    return s;
  }
  const reply = async (userId: string, taskId: string, optionId: string | null, answeredBy: 'button' | 'app') => {
    const r = await lastRequest(taskId);
    await e.t.db.transaction((tx) => applyPermissionAnswerTx(tx, { userId, requestId: r.id, taskId, optionId, answerText: '답', answeredBy, declined: optionId === 'stop', at: new Date() }, async () => null));
    return r.id;
  };

  it('사용자가 만지는 중이면 내려놓고 기다렸다가, 손을 떼면 다시 적지 않고 잇는다', async () => {
    const { userId, taskId, screen } = await typing((screen) => screen.emit({ type: 'userInput' }));
    expect(await lastRequest(taskId)).toMatchObject({ title: '마우스와 키보드에서 3초 동안 손을 떼면 이어 해요', status: 'open', pc: { type: 'busy' } });
    await resumeTask(deps(), taskId, await reply(userId, taskId, null, 'app'));
    expect((await taskRow(taskId)).status).toBe('succeeded');
    expect(screen.done.filter(([what]) => what === 'type')).toEqual([]);
    expect(scripted.seen.at(-1)!.json).toContain('화면을 다시 읽은 뒤');
  });

  it('잠기면 「이어서」·「그만두기」 카드로 묻고, 그만두면 끝낸다', async () => {
    const { userId, taskId, screen } = await typing((screen) => screen.emit({ type: 'desktop', available: false }));
    expect(await lastRequest(taskId)).toMatchObject({ title: 'PC 가 잠겨서 멈췄어요', pc: { type: 'locked' }, options: [{ id: 'resume' }, { id: 'stop' }] });
    const calls = scripted.seen.length;
    await resumeTask(deps(), taskId, await reply(userId, taskId, 'stop', 'button'));
    expect(scripted.seen).toHaveLength(calls);
    expect(screen.done.filter(([what]) => what === 'type')).toEqual([]);
  });
});
