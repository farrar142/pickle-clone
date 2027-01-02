// 관리자가 저장한 한도(명세 24 「한도」). 값은 저장 → 환경값 → 기본의 차례다. 서버 전체에 하나씩이다.
import { eq } from 'drizzle-orm';
import { serverLimits, usagePeriods, type DbExecutor } from '@pickle/db';
import { TAKEOVER_DEFAULTS, TAKEOVER_UNLIMITED_SECONDS, USAGE_DAILY_UNITS_DEFAULT, type UsagePeriod } from '@pickle/protocol';

export const LIMIT_KEYS = [
  'usageDailyUnits',
  'usageWeeklyUnits',
  'usageMonthlyUnits',
  'usageYearlyUnits',
  'callMaxMinutes',
  'callMaxConcurrent',
  'callStartsPerMinute',
  'dictationMaxSeconds',
  'inviteLinkMax',
  'inviteLinkTtlDays',
  'exploreRefreshesPerDay',
  'takeoverHoldSeconds',
  'takeoverDriveSeconds',
  'reportsPerDay',
] as const;

export type LimitKey = (typeof LIMIT_KEYS)[number];
/** 비울 수 없는 칸. */
type RequiredLimitKey = 'usageDailyUnits' | 'dictationMaxSeconds' | 'inviteLinkMax';
/** null 은 「제한 없음」. */
export type LimitValue<K extends LimitKey = LimitKey> = K extends RequiredLimitKey ? number : number | null;
export type SavedLimits = { [K in LimitKey]?: LimitValue<K> };
/** `env` 는 「환경값 사용」: 저장한 것을 지운다. */
export type LimitChanges = { [K in LimitKey]?: LimitValue<K> | 'env' };
export type LimitSource = 'saved' | 'env' | 'default';

export const INVITE_LINK_MAX_DEFAULT = 5;
export const DICTATION_MAX_SECONDS_CEILING = 600;
/** 칸의 수가 이보다 크면 저장하지 않는다(날짜와 DB 의 정수가 넘치지 않는다). */
const COUNT_CEILING = 1_000_000_000;

interface LimitDef {
  env: string;
  nullable: boolean;
  min: number;
  max: number;
  fallback: number | null;
  /** 환경값 하나를 읽는다. 없거나 읽을 수 없으면 undefined. */
  parse: (raw: string) => number | null | undefined;
}

const positive = (raw: string): number | undefined => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};
const nonNegative = (raw: string): number | undefined => {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};
/** 주·월·년 한도의 0 은 한도가 없다는 말이다. */
const offAtZero = (raw: string): number | null | undefined => {
  const n = nonNegative(raw);
  return n === 0 ? null : n;
};
const takeoverSeconds = (raw: string): number | null | undefined => {
  const n = positive(raw);
  return n === TAKEOVER_UNLIMITED_SECONDS ? null : n;
};

const optional = (env: string, parse: LimitDef['parse'] = positive, max = COUNT_CEILING): LimitDef => ({ env, nullable: true, min: 1, max, fallback: null, parse });
const usagePeriod = (env: string): LimitDef => optional(env, offAtZero, Number.MAX_SAFE_INTEGER);

const DEFS: Record<LimitKey, LimitDef> = {
  usageDailyUnits: { env: 'USAGE_DAILY_UNITS', nullable: false, min: 0, max: Number.MAX_SAFE_INTEGER, fallback: USAGE_DAILY_UNITS_DEFAULT, parse: nonNegative },
  usageWeeklyUnits: usagePeriod('USAGE_WEEKLY_UNITS'),
  usageMonthlyUnits: usagePeriod('USAGE_MONTHLY_UNITS'),
  usageYearlyUnits: usagePeriod('USAGE_YEARLY_UNITS'),
  callMaxMinutes: optional('CALLS_MAX_MINUTES'),
  callMaxConcurrent: optional('CALLS_MAX_CONCURRENT'),
  callStartsPerMinute: optional('CALLS_STARTS_PER_MINUTE'),
  dictationMaxSeconds: {
    env: 'DICTATION_MAX_SECONDS',
    nullable: false,
    min: 1,
    max: DICTATION_MAX_SECONDS_CEILING,
    fallback: DICTATION_MAX_SECONDS_CEILING,
    parse: (raw) => {
      const n = positive(raw);
      return n === undefined ? undefined : Math.min(n, DICTATION_MAX_SECONDS_CEILING);
    },
  },
  inviteLinkMax: { env: 'INVITE_LINK_MAX', nullable: false, min: 1, max: COUNT_CEILING, fallback: INVITE_LINK_MAX_DEFAULT, parse: positive },
  // 만료 시각이 날짜로 쓸 수 있는 범위에 남는다.
  inviteLinkTtlDays: optional('INVITE_LINK_TTL_DAYS', positive, 1_000_000),
  exploreRefreshesPerDay: optional('EXPLORE_REFRESHES_PER_DAY'),
  takeoverHoldSeconds: { ...optional('TAKEOVER_HOLD_SECONDS', takeoverSeconds), fallback: takeoverSeconds(String(TAKEOVER_DEFAULTS.holdSeconds))! },
  takeoverDriveSeconds: { ...optional('TAKEOVER_DRIVE_SECONDS', takeoverSeconds), fallback: takeoverSeconds(String(TAKEOVER_DEFAULTS.driveSeconds))! },
  reportsPerDay: optional('REPORTS_PER_DAY'),
};

const valid = (def: LimitDef, value: unknown): value is number | null =>
  value === null ? def.nullable : Number.isInteger(value) && (value as number) >= def.min && (value as number) <= def.max;

/** 그 칸이 받는 범위. 화면이 틀린 까닭을 말할 때 쓴다(판정은 [saveLimits] 가 한다). */
export const limitRange = (key: LimitKey): { nullable: boolean; min: number; max: number } => DEFS[key];

/** 저장한 행에서 아는 칸의 맞는 값만 남긴다. */
function known(raw: Record<string, unknown>): SavedLimits {
  return Object.fromEntries(LIMIT_KEYS.flatMap((key) => (valid(DEFS[key], raw[key]) ? [[key, raw[key]]] : []))) as SavedLimits;
}

/** 읽어 둔 값을 쓰는 시간. 1분 안에 새 값이 보인다. */
const FRESH_MS = 30_000;
/** 읽지 못한 뒤 다시 읽기까지. */
const RETRY_MS = 5_000;
/** 읽기가 이보다 걸리면 읽어 둔 값으로 간다. */
const READ_TIMEOUT_MS = 2_000;

interface Cached {
  saved: SavedLimits;
  at: number;
  ttl: number;
  pending?: Promise<void> | undefined;
}

const cache = new WeakMap<DbExecutor, Cached>();

async function readRow(db: DbExecutor): Promise<SavedLimits> {
  const [row] = await db.select({ saved: serverLimits.saved }).from(serverLimits);
  return known(row?.saved ?? {});
}

/**
 * 저장한 한도. 읽지 못하면 마지막으로 읽은 것이고, 한 번도 읽지 못했으면 빈 것(환경값)이다. 던지지 않는다.
 * 트랜잭션 밖의 `Db` 로 부른다: 안에서 읽다 실패하면 그 트랜잭션이 깨진다.
 */
export async function savedLimits(db: DbExecutor): Promise<SavedLimits> {
  let cached = cache.get(db);
  if (!cached) cache.set(db, (cached = { saved: {}, at: 0, ttl: 0 }));
  const c = cached;
  const age = Date.now() - c.at;
  // 시계가 뒤로 갔으면 다시 읽는다.
  if (age >= 0 && age < c.ttl) return c.saved;
  const keep = (ttl: number) => {
    c.at = Date.now();
    c.ttl = ttl;
  };
  c.pending ??= readRow(db)
    .then(
      (saved) => {
        c.saved = saved;
        keep(FRESH_MS);
      },
      (e: unknown) => {
        console.warn('[limits] 저장한 한도를 읽지 못했다', e instanceof Error ? e.name : typeof e);
        keep(RETRY_MS);
      },
    )
    .finally(() => {
      c.pending = undefined;
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    c.pending,
    new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        keep(RETRY_MS);
        resolve();
      }, READ_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
  return c.saved;
}

/** 지금의 한도 하나. `fallback` 은 시작할 때 읽은 환경값(없으면 기본)이다. */
export async function limitNow<K extends LimitKey>(db: DbExecutor, key: K, fallback: LimitValue<K>): Promise<LimitValue<K>> {
  const saved: LimitValue<K> | undefined = (await savedLimits(db))[key];
  return saved === undefined ? fallback : saved;
}

type Env = Record<string, string | undefined>;

function resolve(key: LimitKey, saved: SavedLimits, env: Env): { value: number | null; source: LimitSource } {
  const stored = saved[key];
  if (stored !== undefined) return { value: stored, source: 'saved' };
  const raw = env[DEFS[key].env]?.trim();
  const parsed = raw ? DEFS[key].parse(raw) : undefined;
  return parsed === undefined ? { value: DEFS[key].fallback, source: 'default' } : { value: parsed, source: 'env' };
}

export interface LimitStatus {
  revision: number;
  limits: Record<LimitKey, { value: number | null; source: LimitSource }>;
}

/** 관리자 화면에 보일 지금 값과 출처. 읽어 둔 것을 쓰지 않고, 읽지 못하면 던진다. */
export async function limitStatus(db: DbExecutor, env: Env = process.env): Promise<LimitStatus> {
  const [row] = await db.select().from(serverLimits);
  const saved = known(row?.saved ?? {});
  return { revision: row?.revision ?? 0, limits: Object.fromEntries(LIMIT_KEYS.map((key) => [key, resolve(key, saved, env)])) as LimitStatus['limits'] };
}

const PERIOD_KEYS = { week: 'usageWeeklyUnits', month: 'usageMonthlyUnits', year: 'usageYearlyUnits' } as const satisfies Record<UsagePeriod, LimitKey>;

/** 그 기간 한도를 세고 있는가. 하루 한도를 끄면 함께 꺼진다. */
const counting = (period: UsagePeriod, saved: SavedLimits, env: Env): boolean => resolve('usageDailyUnits', saved, env).value! > 0 && (resolve(PERIOD_KEYS[period], saved, env).value ?? 0) > 0;

export type SaveLimitsResult = { ok: true; revision: number } | { ok: false; reason: 'conflict' } | { ok: false; reason: 'invalid'; keys: LimitKey[] };

/**
 * 고친 칸만 저장한다. 한 칸이라도 틀리거나 `revision` 뒤에 누가 저장했으면 아무것도 저장하지 않는다.
 * 꺼져 있던 주·월·년 한도는 켠 때부터 세므로 그동안의 셈을 지운다.
 */
export async function saveLimits(db: DbExecutor, input: { revision: number; changes: LimitChanges }, env: Env = process.env): Promise<SaveLimitsResult> {
  const changes = LIMIT_KEYS.flatMap((key) => (input.changes[key] === undefined ? [] : [[key, input.changes[key]] as const]));
  const wrong = changes.filter(([key, value]) => value !== 'env' && !valid(DEFS[key], value)).map(([key]) => key);
  if (wrong.length > 0) return { ok: false, reason: 'invalid', keys: wrong };
  return db.transaction(async (tx) => {
    await tx.insert(serverLimits).values({ id: 1 }).onConflictDoNothing();
    const [row] = await tx.select().from(serverLimits).where(eq(serverLimits.id, 1)).for('update');
    if (row!.revision !== input.revision) return { ok: false, reason: 'conflict' };
    const before = known(row!.saved);
    const next: Record<string, number | null> = { ...before };
    for (const [key, value] of changes) {
      if (value === 'env') delete next[key];
      else next[key] = value!;
    }
    const revision = input.revision + 1;
    await tx.update(serverLimits).set({ saved: next, revision }).where(eq(serverLimits.id, 1));
    for (const period of Object.keys(PERIOD_KEYS) as UsagePeriod[]) {
      if (!counting(period, before, env) && counting(period, next as SavedLimits, env)) await tx.delete(usagePeriods).where(eq(usagePeriods.period, period));
    }
    return { ok: true, revision };
  });
}
