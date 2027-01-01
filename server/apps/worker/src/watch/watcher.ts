// 지켜보기 하나를 확인한다(명세 11 §9). 받기(`PageFetcher`)·열기(`PageReader`)는 어댑터고, 페이지 글은 읽는 모델에만 간다.
// 앞 값·실패 수·robots 는 `watch_state` 에 적는다. 신호를 적고 알리는 것은 부르는 쪽이 한다.
import { createHash } from 'node:crypto';
import { material } from '@pickle/agent';
import { optionsOf, triggerOf } from '@pickle/events';
import { CHECK_EVERY, everyText } from '@pickle/protocol';
import { isSeatWatch, seatEveryMs, webEveryMs } from '@pickle/core/automation/seats.js';
import { pageLabel, type PageFetchResult, type WebTrigger } from '@pickle/protocol';
import { NeedsComputer, type AutomationRow, type Checked, type Signal, type WebWatcher } from '@pickle/core/base/automationContract.js';
import { maskKeepingValues, outsideLine } from '@pickle/core/connect/mask.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { extractWithReader } from './extract.js';
import { judge, type Change, type Found, type Memory } from './judge.js';
import { asksHuman, looksLikeLogin, pageHash, readPage, type Page } from './page.js';
import type { PageFetcher } from './pageFetcher.js';
import type { PageRead, PageReader } from './pageReader.js';
import { robotsAllow, robotsRules, type RobotsRule } from './robots.js';
import { sharedFetcher, sharedKey } from './shared.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** 나눠 읽은 것이 다음 차례에는 지나 있게 간격보다 이만큼 짧게 둔다. */
const SHARE_SLACK_MS = 5_000;
const SEATS_JITTER = 30_000;
const CONFIRM_AFTER = MINUTE;
/** 우리 쪽이 바빠 못 본 것은 곧 다시 본다. */
const RETRY_AFTER = 5 * MINUTE;
const STRIKES_MAX = 5;
const FIRST_STRIKES_MAX = 3;
const GONE_MAX = 2;
export const JITTER = 10 * MINUTE;

export interface WatchState {
  /** 읽은 페이지 이름(가리고 자른 것). */
  pageName?: string;
  memory?: Memory;
  /** 판정을 끝낸 페이지의 해시. 같으면 모델을 부르지 않는다. */
  hash?: string;
  pendingHash?: string;
  strikes?: number;
  gone?: number;
  /** 429 로 벌린 간격. */
  backoffMs?: number;
  /** 첫 확인에서 로그인 화면을 만났는가. 이 값을 적기 전에 켠 것에는 없다. */
  login?: boolean;
  /** origin 마다 하루. */
  robots?: Record<string, { at: number; rules: RobotsRule[] }>;
}

export interface WatcherOptions {
  fetcher: PageFetcher;
  /** 작업 컴퓨터로 열기(#891). */
  reader?: PageReader;
  /** 값 뽑기 하루 한도(§6). 다 썼으면 알리고 다시 볼 때를 준다. */
  takeExtract(deps: FeatureDeps, automation: AutomationRow): Promise<{ ok: true } | { ok: false; resumeAt: Date }>;
}

type Result = Omit<Checked, 'automationId' | 'watchState'>;
type Compared = Result & { found?: Found };
/** 이번 확인은 여기서 끝난다. */
type Stop = { stop: Result };

interface Run {
  deps: FeatureDeps;
  o: WatcherOptions;
  automation: AutomationRow;
  trigger: WebTrigger;
  state: WatchState;
  first: boolean;
  seats: boolean;
}

const everyMs = (run: Run, method: 'fetch' | 'computer'): number => webEveryMs(run.trigger, method);

const after = (run: Run, ms: number) => new Date(run.deps.now().getTime() + ms);

/** 첫 확인이 실패하면 사용자가 까닭을 곧 알 수 있게 평소 간격을 기다리지 않는다. */
export const FIRST_RETRY_AFTER = MINUTE;

/** 첫 확인의 실패 뒤에는 곧 다시 본다. */
const retry = (run: Run): Result => ({ signals: [], notChecked: true, ...(run.first ? { nextCheckAt: after(run, FIRST_RETRY_AFTER) } : {}) });

/** 실패 1회. 첫 확인은 세 번, 그 뒤는 다섯 번 이어지면 멈춘다. */
function strike(run: Run): Result {
  run.state.strikes = (run.state.strikes ?? 0) + 1;
  const max = run.first ? FIRST_STRIKES_MAX : STRIKES_MAX;
  return run.state.strikes >= max ? paused(run.first ? 'unreadable' : 'failures') : retry(run);
}

const paused = (pause: NonNullable<Result['pause']>): Result => ({ signals: [], notChecked: true, pause });
const later = (run: Run, ms: number): Result => ({ signals: [], notChecked: true, nextCheckAt: after(run, ms) });

/** 받지 못했거나 2xx 가 아닌 답. */
function refused(run: Run, res: PageFetchResult): Result {
  if (!res.ok) {
    if (res.reason === 'rate' || res.reason === 'busy' || res.reason === 'unavailable') return later(run, Math.max((res.retryAfterSeconds ?? 0) * 1000, run.seats ? Math.min(RETRY_AFTER, everyMs(run, 'fetch')) : RETRY_AFTER));
    if (res.reason === 'url' || res.reason === 'blocked') return paused('blocked');
    return strike(run);
  }
  // 좌석 지켜보기는 거절당하면 간격을 벌려 다시 두드리지 않고 멈춘다.
  if (res.status === 429 && run.seats) return paused('blocked');
  if (res.status === 429) {
    const wait = res.retryAfterSeconds ? res.retryAfterSeconds * 1000 : (run.state.backoffMs ?? CHECK_EVERY.fetch) * 2;
    run.state.backoffMs = Math.min(wait, DAY);
    return later(run, run.state.backoffMs);
  }
  if (res.status === 404 || res.status === 410) {
    run.state.gone = (run.state.gone ?? 0) + 1;
    return run.state.gone >= GONE_MAX ? paused('gone') : retry(run);
  }
  if (res.status === 403) return paused('blocked');
  return strike(run);
}

/** 그 주소를 robots.txt 가 허락하는가. `robots.txt` 가 없으면(4xx) 허락, 받지 못하면 이번에는 보지 않는다(RFC 9309). */
async function robots(run: Run, url: string): Promise<{ allowed: boolean } | Stop> {
  const { origin } = new URL(url);
  const now = run.deps.now().getTime();
  let found = run.state.robots?.[origin];
  if (!found || now - found.at >= DAY) {
    const res = await run.o.fetcher.fetch(`${origin}/robots.txt`, run.automation.userId);
    const none = res.ok ? res.status >= 400 && res.status < 500 && res.status !== 429 : res.reason === 'type' || res.reason === 'size';
    if (!none && !(res.ok && res.status >= 200 && res.status < 300)) return { stop: refused(run, res) };
    found = { at: now, rules: res.ok && !none ? robotsRules(res.text) : [] };
    // 넘겨짚기로 다녀온 곳까지 두 곳만 둔다.
    run.state.robots = Object.fromEntries([...Object.entries(run.state.robots ?? {}).filter(([o]) => o !== origin).slice(-1), [origin, found]]);
  }
  return { allowed: robotsAllow(found.rules, url) };
}

/** `probe` 는 컴퓨터로 열어 로그인 화면이 나오는지 봐야 안다. */
type Opening = 'computer' | 'probe';
type Fetched = { page: Page } | Stop | Opening;

/** robots 를 따르지 않는 「로그인해서 보는 페이지」: 저장 로그인이 있고 첫 확인에서 로그인 화면을 만난 것. */
async function behindLogin(run: Run): Promise<boolean> {
  if (!(run.state.login ?? !run.first)) return false;
  return !!(await run.o.reader?.hasLogin(run.deps, { automation: run.automation, url: run.trigger.url }));
}

/** 로그인해서 보는 페이지는 컴퓨터로 본다. 막힌 공개 페이지는 컴퓨터로도 보지 않는다. */
async function blocked(run: Run): Promise<Stop | Opening> {
  if (await behindLogin(run)) return 'computer';
  if (run.first && run.state.login === undefined && (await run.o.reader?.hasLogin(run.deps, { automation: run.automation, url: run.trigger.url }))) return 'probe';
  return { stop: paused('robots') };
}

/** 컴퓨터 방식도 공개 페이지는 열기 전에 robots 를 본다. */
async function reopened(run: Run): Promise<Stop | Opening> {
  if (await behindLogin(run)) return 'computer';
  const found = await robots(run, run.trigger.url);
  if ('stop' in found) return found;
  return found.allowed ? 'computer' : blocked(run);
}

/** 글만 받는다. 컴퓨터로 봐야 하는 페이지면 `computer`. */
async function fetched(run: Run): Promise<Fetched> {
  const url = run.trigger.url;
  const before = await robots(run, url);
  if ('stop' in before) return before;
  if (!before.allowed) return blocked(run);
  const res = await run.o.fetcher.fetch(url, run.automation.userId);
  // 확인 화면은 거절 상태 코드로도 온다.
  if (run.seats && res.ok && asksHuman(res.text)) return { stop: paused('human') };
  if (!res.ok || res.status < 200 || res.status >= 300) {
    if (res.ok && res.status === 403 && run.o.reader && !run.seats) return 'computer';
    return { stop: refused(run, res) };
  }
  if (res.url !== url) {
    const there = await robots(run, res.url);
    if ('stop' in there) return there;
    if (!there.allowed) return blocked(run);
  }
  const page = readPage(res.text, res.contentType);
  const login = looksLikeLogin(page, res.url);
  if (login && run.first) run.state.login = true;
  if (login || (!page.text && !page.product)) {
    if (run.o.reader) return 'computer';
    return { stop: run.first ? paused('unreadable') : strike(run) };
  }
  return { page };
}

/** 구조화 데이터에 있으면 그것, 아니면 읽는 모델. */
async function extract(run: Run, page: Page): Promise<Found | null | Stop> {
  const { watch, about } = run.trigger;
  const data = page.product;
  if (watch === 'price' && data?.price !== undefined && data.currency) return { watch, price: data.price, currency: data.currency };
  if (watch === 'stock' && data?.inStock !== undefined) return { watch, inStock: data.inStock };
  // 볼 곳을 못 정한 글 지켜보기는 모델 없이 페이지 글 전체를 견준다.
  if (watch === 'text' && !about) return { watch, value: createHash('sha256').update(page.text).digest('hex'), whole: true };
  const quota = await run.o.takeExtract(run.deps, run.automation);
  if (!quota.ok) return { stop: { signals: [], notChecked: true, nextCheckAt: quota.resumeAt } };
  const memory = run.state.memory;
  let previous = memory?.base;
  if (memory?.base?.watch === 'price' && memory.last !== undefined) previous = { ...memory.base, price: memory.last };
  if (watch === 'items' && memory?.seen) previous = { watch, items: memory.seen.slice(0, 20) };
  return extractWithReader({ router: run.deps.router, userId: run.automation.userId, allowed: run.deps.connect.personalDataProviders, watch, about, previous, text: page.text });
}

const shown = (text: string) => material(maskKeepingValues(text).replace(/\s+/g, ' ').trim());

const PAGE_NAME_MAX = 40;
/** 「」 안에 두므로 안의 낫표는 겹낫표로 바꾼다. */
const nameOfPage = (title: string): string => outsideLine(title, PAGE_NAME_MAX).replace(/「/g, '『').replace(/」/g, '』');

const wonOf = (o: { price: number; currency: string }) => (o.currency === 'KRW' ? `${o.price.toLocaleString('ko-KR')}원` : `${o.price.toLocaleString('ko-KR')} ${o.currency}`);

/** 말풍선 글. 뽑은 것은 바깥 글이라 「」 안에만 두고, 주소는 사용자가 적은 것만 붙인다. */
export function changeText(change: Change, url: string, pageName?: string): string {
  const what = (): string => {
    switch (change.watch) {
      case 'price':
        return change.from === undefined ? `지금 값: ${shown(wonOf(change))}` : `값이 바뀌었어요: ${shown(`${wonOf({ price: change.from, currency: change.currency })} → ${wonOf(change)}`)}`;
      case 'stock':
        return '지금 살 수 있어요';
      case 'text':
        return change.whole ? '페이지 글이 바뀌었어요' : `바뀌었어요: ${shown(change.value)}`;
      case 'items':
        return `새 글: ${change.items.slice(0, 5).map(shown).join(', ')}${change.items.length > 5 ? ` 외 ${change.items.length - 5}개` : ''}`;
    }
  };
  return [...(pageName ? [`「${pageName}」`] : []), what(), url].join('\n');
}

const cadenceText = (run: Run, method: 'fetch' | 'computer') => {
  const every = everyText(everyMs(run, method));
  return method === 'computer' ? `작업 컴퓨터로 봐야 해서 ${every}마다 확인해요` : `${every}마다 확인해요`;
};

/** 첫 확인에서 읽은 것. 바깥 글은 「」 안에만 둔다. */
function readText(found: Found): string {
  switch (found.watch) {
    case 'price':
      return `지금 값 ${shown(wonOf(found))}`;
    case 'stock':
      return found.inStock ? '지금 살 수 있어요' : '지금은 품절이에요';
    case 'text':
      return found.whole ? '지금 글을 읽어 뒀어요' : `지금 글 ${shown(found.value)}`;
    case 'items':
      return `지금 첫 글 ${shown(found.items[0]!)}`;
  }
}

/**
 * 첫 확인의 결과를 말한다. 조건이 벌써 맞으면 그 알림에 주기를 붙이고(한 번만 알리는 것은 끝나므로 빼고), 아니면 읽은 것과 주기를 한 말풍선으로 낸다.
 */
function sayFirst(run: Run, result: Compared): Result {
  const { found, ...rest } = result;
  if (!run.first || rest.notChecked || rest.nextCheckAt || !found) return rest;
  const every = cadenceText(run, rest.method ?? 'fetch');
  const page = pageLabel(run.trigger.url, run.state.pageName);
  if (rest.signals.length === 0) return { ...rest, first: [...(page ? [page] : []), `${readText(found)}, ${every}`].join('\n') };
  if (optionsOf(run.automation).repeat === 'once') return rest;
  return { ...rest, signals: rest.signals.map((s) => ({ ...s, summary: `${s.summary}\n${every}` })) };
}

/** 페이지 하나를 앞과 견준다. `confirm` 이면 한 번 더 받아야 한다. */
async function compare(run: Run, page: Page): Promise<Compared | 'confirm'> {
  const { state } = run;
  const hash = pageHash(page);
  const name = page.title ? nameOfPage(page.title) : '';
  if (name) state.pageName = name;
  const pending = state.memory?.pending;
  const done = (signals: Signal[]): Result => {
    delete state.strikes;
    delete state.gone;
    delete state.backoffMs;
    delete state.pendingHash;
    return { signals };
  };
  if (!pending && hash === state.hash) return done([]);
  const found = pending && hash === state.pendingHash ? pending : await extract(run, page);
  if (found && 'stop' in found) return found.stop;
  const judged = found ? judge(run.trigger, state.memory, found) : null;
  if (!judged || judged.kind === 'mismatch') return strike(run);
  state.memory = judged.memory;
  if (judged.kind === 'confirm') {
    state.pendingHash = hash;
    delete state.strikes;
    return 'confirm';
  }
  // 확인에서 버린 페이지의 해시는 적지 않는다. 다음 차례에 다시 견준다.
  if (!pending || judged.change) state.hash = hash;
  if (!judged.change) return { ...done([]), found: found! };
  return { ...done([{ dedupeKey: `web:${run.deps.now().toISOString()}`, summary: changeText(judged.change, run.trigger.url, state.pageName) }]), found: found! };
}

/** 컴퓨터로 한 번 열어 본다. 확인할 것이 있으면 같은 열기에서 새로 고친다. */
function computer(run: Run, opening: Opening): Promise<Result> {
  const reader = run.o.reader;
  if (!reader) return Promise.resolve(paused('unreadable'));
  // 남겨 둔 로그인 상태를 되살리면 로그인 화면이 나오지 않는다.
  const fresh = opening === 'probe';
  const soldOut = sharedKey('soldout', run.trigger.url, run.trigger.about ?? '');
  const visit = () => reader.visit(run.deps, { automation: run.automation, url: run.trigger.url, ...(fresh ? { fresh } : {}) }, async (load) => {
    for (let again = false; ; again = true) {
      const read: PageRead = await load();
      if (read.login && run.first) run.state.login = true;
      if (!read.ok) {
        if (read.skipped) return { signals: [], notChecked: true as const };
        if ('status' in read) return refused(run, { ok: true, status: read.status, url: run.trigger.url, contentType: 'text/html', text: '' });
        if ('waiting' in read) return { signals: [], notChecked: true as const, waiting: read.waiting };
        return paused(read.pause);
      }
      // 막힌 주소와 넘어간 주소는 로그인해서 보는 페이지만 읽는다.
      const exempt = !!read.login || (await behindLogin(run));
      if (!exempt && opening === 'probe') return paused('robots');
      if (!exempt && read.url !== run.trigger.url) {
        const there = await robots(run, read.url);
        if ('stop' in there) return there.stop;
        if (!there.allowed) return paused('robots');
      }
      if (run.seats && asksHuman(read.body)) return paused('human');
      const page = readPage(read.body, read.contentType);
      if (!page.text && !page.product) return run.first ? paused('unreadable') : strike(run);
      const result = await compare(run, page);
      // 로그인 없이 본 「매진」은 같은 페이지를 보는 사람들이 나눠 쓴다.
      if (run.seats && !read.login && result !== 'confirm' && result.found?.watch === 'stock' && !result.found.inStock && !(await reader.hasLogin(run.deps, { automation: run.automation, url: run.trigger.url })))
        await run.deps.redis.set(soldOut, '1', 'PX', everyMs(run, 'computer') - SHARE_SLACK_MS);
      if (result !== 'confirm') return sayFirst(run, { ...result, method: 'computer' });
      if (again) return { signals: [], notChecked: true as const };
    }
  }).catch((e: unknown) => {
    if (e instanceof NeedsComputer) throw e;
    // 컴퓨터가 뜨지 않거나 시간을 넘긴 것은 실패 1회다.
    console.error('[worker] 지켜보기 확인 실패', { automationId: run.automation.id }, (e as Error).message);
    return strike(run);
  });
  if (!run.seats || run.first) return visit();
  return (async () => {
    const known = (await run.deps.redis.get(soldOut)) && !(await reader.hasLogin(run.deps, { automation: run.automation, url: run.trigger.url }));
    return known ? { signals: [], method: 'computer' as const } : visit();
  })();
}

/** 처음 잡은 확인 시각은 자동화마다 흩뜨린다. */
const jitter = (id: string) => (parseInt(id.replace(/-/g, '').slice(-8), 16) || 0) % JITTER;

export function webWatcher(o: WatcherOptions): WebWatcher {
  return {
    trigger: 'web',
    async check(deps, { automation }) {
      const trigger = triggerOf(automation) as WebTrigger;
      const seats = isSeatWatch(trigger);
      const run: Run = {
        deps,
        o: seats ? { ...o, fetcher: sharedFetcher(o.fetcher, deps.redis, seatEveryMs('fetch') - SHARE_SLACK_MS) } : o,
        seats,
        automation,
        trigger,
        state: structuredClone((automation.watchState ?? {}) as WatchState),
        first: !automation.baselineAt,
      };
      const got = automation.method === 'computer' ? await reopened(run) : await fetched(run);
      let result: Result;
      if (got === 'computer' || got === 'probe') result = await computer(run, got);
      else if ('stop' in got) result = got.stop;
      else {
        const compared = await compare(run, got.page);
        result = compared === 'confirm' ? { signals: [], method: 'fetch', nextCheckAt: after(run, CONFIRM_AFTER) } : sayFirst(run, { ...compared, method: 'fetch' });
      }
      if (run.first && !result.notChecked && !result.pause) run.state.login ??= false;
      if (run.first && !result.notChecked && !result.nextCheckAt) result.nextCheckAt = after(run, everyMs(run, result.method ?? 'fetch') + (seats ? jitter(automation.id) % SEATS_JITTER : jitter(automation.id)));
      // 본 것이 있으면 기다리던 것은 풀린 것이다.
      if (automation.waiting && !result.notChecked) result.waiting = null;
      return { automations: [{ automationId: automation.id, watchState: run.state, ...result }] };
    },
  };
}
