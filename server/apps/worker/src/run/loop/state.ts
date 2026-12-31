import type { PayVerdict } from '@pickle/agent';
/**
 * 작업 루프의 상태는 여기 한곳에서 선언한다. 상태를 더할 때는 `saved`(대기에 남는다)나 `job`(이번 job 에서만 산다) 가운데
 * 하나를 골라야 하고, `saved` 는 내 PC 로 옮길 때 가져갈지(`moved`)도 정한다. 저장(`snapshot`)과 복원(`restore`)은 둘 다 이 선언을 돈다.
 */
import type { ModelMessage } from 'ai';
import type { AgentCall, toolResultMessage } from '@pickle/agent';
import type { VaultMark } from '@pickle/computer';
import { isScreenTool } from '@pickle/pc-protocol';
import { ResultFiles, type ResultFile } from '@pickle/core/task/artifacts.js';
import { hideScreen, SCREEN_HIDDEN, shrinkHistory } from '../../base/history.js';
import type { ResumeState } from '@pickle/core/task/permission.js';
import type { PcApproval } from '@pickle/pc-protocol';
import type { ApprovedCall } from '@pickle/core/base/feature.js';

export type ToolResults = Parameters<typeof toolResultMessage>[0];

/** 내려놓았던 PC 호출. 답이 온 뒤 같은 순번으로 다시 한다. */
export interface PcResume {
  callId: string;
  seq: number;
  approval?: PcApproval;
  refused?: string;
  handedBack?: string;
  /** 연결한 앱의 도구 카드를 승인받았다. */
  approved?: ApprovedCall;
}

type Flags = ResumeState['state']['flags'];

interface Keep<T> {
  write: (out: ResumeState, value: T, ctx: { peer: boolean }) => void;
  read: (saved: ResumeState) => T;
  /** 컴퓨터를 열기 전에 복원한다: 여는 도중 실패하거나 그만둬도 쓰는 값. */
  early?: boolean;
  /** `use_pc` 로 내 PC 에 옮겨 갈 때 가져간다. 가져가지 않으면 까닭을 적는다. */
  moved: true | { dropped: string };
}

interface SavedField<T> {
  initial: () => T;
  keep: Keep<T>;
}
interface JobField<T> {
  initial: () => T;
  keep?: undefined;
}

const job = <T>(initial: () => T): JobField<T> => ({ initial });
const saved = <T>(initial: () => T, keep: Keep<T>): SavedField<T> => ({ initial, keep });

/** `state.flags` 의 참·거짓·수. `whenSet` 이면 값이 있을 때만 적는다. */
const flag = <K extends keyof Flags>(key: K, initial: NonNullable<Flags[K]>, o: { moved: Keep<unknown>['moved']; whenSet?: boolean; early?: boolean }) =>
  saved<NonNullable<Flags[K]>>(() => initial, {
    write: (out, value) => {
      if (!o.whenSet || value) out.state.flags[key] = value;
    },
    read: (s) => s.state.flags[key] ?? initial,
    early: o.early,
    moved: o.moved,
  });

export const FIELDS = {
  /** 모델 이력. 저장할 때 화면에서 읽은 것을 가리고 줄인다. */
  messages: saved<ModelMessage[]>(() => [], {
    write: (out, v) => void (out.messages = shrinkHistory(hideScreen(v))),
    read: (s) => s.messages,
    moved: { dropped: '`Handoff.messages` 로 따로 간다' },
  }),
  /** 도구 단계 순번. */
  seq: saved<number>(() => 0, {
    write: (out, v) => void (out.state.seq = out.state.stepCount = v),
    read: (s) => s.state.stepCount,
    moved: true,
  }),
  files: saved<ResultFiles>(() => new ResultFiles(), {
    write: (out, v) => void (out.state.resultFiles = v.list()),
    read: (s) => {
      const files = new ResultFiles();
      files.restore(s.state.resultFiles);
      return files;
    },
    early: true,
    moved: true,
  }),
  fileWriteTried: flag('fileWriteTried', false, { moved: true }),
  fileWritten: flag('fileWritten', false, { moved: true }),
  lastToolOk: flag('lastToolOk', true, { moved: true }),
  /** 허락 답을 받은 뒤 사이트에서 누르거나 입력한 적이 있다. */
  acted: flag('acted', false, { moved: true }),
  /** 누르기·입력하려 한 적(실패한 것 포함): 허락 답을 받은 뒤 / 한 번이라도. */
  touchedAfterAnswer: flag('touched', false, { moved: true }),
  everTouched: flag('everTouched', false, { moved: true }),
  /** 허락 답을 받은 적이 있다. */
  permitted: flag('permitted', false, { early: true, moved: true }),
  /** 입력 카드나 화면 넘겨받기를 그만둔 뒤 누르기·입력·파일 쓰기가 한 번도 없었다(#333). */
  refusedIdle: flag('refusedIdle', false, { whenSet: true, early: true, moved: true }),
  /** 바꿔 말한 뒤 새 허락을 아직 받지 않았다: 결제 단추를 누르지 않는다. */
  mustAsk: flag('mustAsk', false, { whenSet: true, early: true, moved: true }),
  /** 허락 요청이 한도로 거절됐다: 새 허락이나 바꾸는 말 전까지 사이트를 움직이지 않는다(#327). */
  limitRefused: flag('limitRefused', false, { whenSet: true, early: true, moved: true }),
  /** 도구 호출 한도를 세기 시작한 곳. 사용자가 바꾸라고 답할 때마다 새로 센다(#306). */
  stepBase: flag('stepBase', 0, { moved: true }),
  /** 모델을 부른 횟수. `stepBase` 와 함께 새로 센다. */
  modelCalls: flag('modelCalls', 0, { whenSet: true, moved: true }),
  /** 허락 요청 한도를 세기 시작한 곳(#312). */
  askBase: flag('askBase', 0, { moved: true }),
  /** 사용자가 마지막으로 바꿔 말한 때. */
  changedAt: saved<Date | null>(() => null, {
    write: (out, v) => {
      if (v) out.state.flags.changedAt = v.toISOString();
    },
    read: (s) => (s.state.flags.changedAt ? new Date(s.state.flags.changedAt) : null),
    early: true,
    moved: true,
  }),
  /** 부탁 작업: 허락을 여쭌 호출마다 그때 열려 있던 호스트. 승인은 그 호스트에서만 센다. */
  askedHosts: saved<Record<string, string>>(() => ({}), {
    write: (out, v, { peer }) => {
      if (peer) out.state.flags.askedHosts = v;
    },
    read: (s) => ({ ...s.state.flags.askedHosts }),
    early: true,
    moved: { dropped: '부탁 작업은 내 PC 로 옮기지 않는다' },
  }),

  /** 아직 실행하지 않은 도구 호출. */
  pending: job<AgentCall[]>(() => []),
  /** 바로 앞 차례의 호출과, 그것이 그대로 이어진 횟수. */
  repeated: job(() => ({ turn: '', times: 0 })),
  /** 모델 출력이 상한에 걸려 `pending` 의 마지막 입력이 잘려 있다. */
  truncated: job(() => false),
  /** 내려놓을 때까지 나온 같은 응답의 결과. */
  carried: job<ToolResults>(() => []),
  pcResume: job<PcResume | null>(() => null),
  /** 모델이 「거절됐거나 되묻느라 하지 않았다」고 알렸다. 그 뒤에 다시 허락을 받으면 거둔다. */
  declined: job(() => false),
  /** 모델이 「막혀서 하지 못했다」고 알렸다. */
  gaveUp: job(() => false),
  /** 연결이 끊겨 승인·대기 중이던 도구를 부르지 못했다. */
  cutOff: job(() => false),
  /** 다시 물어도 마지막 답에 결과가 없었다. */
  noResult: job(() => false),
  /** 일하는 중에 사용자가 바꿔 말했다. */
  changed: job(() => false),
  /** 마지막 답이 어느 선택지와도 뜻이 같지 않은 채팅 말이다(허락이 확실하지 않다). */
  freeAnswer: job(() => false),
  /** 한도로 막혔는데도 모델이 움직이려 한 횟수. */
  blockedActions: job(() => 0),
  /** 막은 결제 누름. 같은 것이 다시 막히면 `blockedActions` 로 센다. */
  blockedPresses: job(() => new Set<string>()),
  /** 모델이 판정한 누름. 누름이 일어나면 비운다. */
  payVerdicts: job(() => new Map<string, PayVerdict>()),
  /** 오늘 예약 작업의 컴퓨터 횟수를 다 써서 열지 않았다. */
  computerDenied: job(() => false),
  /** 직접 조작을 기다리다 시간이 넘어 하지 못했다. */
  takeoverMissed: job(() => false),
  answer: job(() => ''),
  /** 기다린 시간을 뺀 시작 시각. */
  startedAt: job(() => new Date(0)),
  /** 지금 연 가게 페이지(허락 카드의 사이트 줄). */
  pageUrl: job<string | null>(() => null),
  /** 마지막으로 본 페이지의 호스트(화면을 직접 읽을 수 없을 때). */
  lastHost: job(() => ''),
  /** 「이미 허락받았다」고 한 번 돌려보낸 승인. 다시 물으면 카드를 띄운다. */
  reminded: job(() => new Set<string>()),
};

type Fields = typeof FIELDS;
export type State = { [K in keyof Fields]: Fields[K] extends { initial: () => infer T } ? T : never };
export type SavedKey = { [K in keyof Fields]: Fields[K] extends SavedField<never> | { keep: object } ? K : never }[keyof Fields];

const entries = Object.entries(FIELDS) as Array<[keyof Fields, { initial: () => unknown; keep?: Keep<unknown> }]>;

export const freshState = (): State => Object.fromEntries(entries.map(([k, f]) => [k, f.initial()])) as State;

/** 대기를 건너는 값을 `ResumeState` 꼴로. `others` 는 같은 응답의 다른 호출 결과다. */
export function snapshot(s: State, o: { peer: boolean; others: ToolResults; vaultMark?: VaultMark; pc?: ResumeState['pc']; onPc?: boolean }): ResumeState {
  const out = { messages: [], state: { seq: 0, resultFiles: [], flags: {}, stepCount: 0 } } as unknown as ResumeState;
  for (const [key, field] of entries) field.keep?.write(out, s[key], o);
  // 화면에서 읽은 것은 저장하지 않는다.
  if (o.others.length > 0) out.results = hideResults(o.others);
  if (o.vaultMark) out.state.vaultMark = o.vaultMark;
  if (o.pc) out.pc = o.pc;
  if (o.onPc) out.state.onPc = true;
  return out;
}

/** 저장하는 결과에서 화면에서 읽은 것을 가린다. */
export const hideResults = (results: ToolResults): ToolResults => results.map((r) => (isScreenTool(r.call.name) ? { call: r.call, ok: r.ok, text: SCREEN_HIDDEN } : r));

/** 채널에 싣는 꼴이 상태와 다른 값: JSON 으로 옮겨지는 꼴로 바꾼다. */
const CODECS: Partial<Record<keyof Fields, { to: (v: never) => unknown; from: (v: never) => unknown }>> = {
  files: {
    to: (v: ResultFiles) => v.list(),
    from: (v: ResultFile[]) => {
      const files = new ResultFiles();
      files.restore(v);
      return files;
    },
  },
  changedAt: { to: (v: Date | null) => v?.toISOString() ?? null, from: (v: string | null) => (v ? new Date(v) : null) },
};

const savedKeys = entries.filter(([, field]) => field.keep).map(([key]) => key);

/** 체크포인트의 채널: `saved` 값과, 대기를 건너야 하는 `resume.results`·`resume.pc`·`resume.state.vaultMark`. */
export const CHANNELS: string[] = [...savedKeys, 'results', 'pc', 'vaultMark'];
/** 처음 저장할 때부터 있던 채널. 어느 저장에도 값이 있어야 한다. 채널을 더해도 여기에는 넣지 않는다. */
export const FIRST_CHANNELS: string[] = ['messages', 'seq', 'files', 'fileWriteTried', 'fileWritten', 'lastToolOk', 'acted', 'touchedAfterAnswer', 'everTouched', 'permitted', 'refusedIdle', 'mustAsk', 'limitRefused', 'stepBase', 'askBase', 'changedAt', 'askedHosts', 'results', 'pc', 'vaultMark'];

export function channelsOf(s: State, o: { others: ToolResults; vaultMark?: VaultMark; pc?: ResumeState['pc'] }): Record<string, unknown> {
  const out: Record<string, unknown> = { results: o.others, pc: o.pc ?? null, vaultMark: o.vaultMark ?? null };
  for (const key of savedKeys) out[key] = CODECS[key] ? CODECS[key].to(s[key] as never) : s[key];
  return out;
}

/** 채널 값을 `ResumeState` 꼴로 되돌린다: 앞 버전의 `tasks.resume` 과 같은 복원 코드(`restore.ts`)가 읽는다. */
export function fromChannels(values: Record<string, unknown>, o: { peer: boolean; onPc: boolean }): ResumeState {
  const s = freshState() as Record<keyof Fields, unknown>;
  // 저장할 때 없던 채널은 처음 값을 둔다.
  for (const key of savedKeys) if (values[key] !== undefined) s[key] = CODECS[key] ? CODECS[key].from(values[key] as never) : values[key];
  return snapshot(s as State, { ...o, others: (values.results as ToolResults | null) ?? [], vaultMark: (values.vaultMark as VaultMark | null) ?? undefined, pc: (values.pc as ResumeState['pc']) ?? undefined });
}

/** 저장한 값 가운데 `pick` 이 고른 것을 상태에 되살린다. */
export function restore(s: State, from: ResumeState, pick: (key: keyof Fields, keep: Pick<Keep<unknown>, 'early' | 'moved'>) => boolean): void {
  const target = s as Record<keyof Fields, unknown>;
  for (const [key, field] of entries) if (field.keep && pick(key, field.keep)) target[key] = field.keep.read(from);
}
