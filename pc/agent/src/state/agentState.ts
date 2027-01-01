// PC 가 디스크에 남기는 것: 실행 기록(7일), 일마다의 표시와 오염 기록(90일). 명세 08 §10·§13·§14.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import type { AskReason } from '@pickle/pc-protocol';
import type { Journal, MarkStore, Release, ReleaseStore, TaskMarks } from '@pickle/pc-protocol/agent';

/** 승인은 물은 까닭에만 통한다. 새 사이트 승인은 어느 승인이든 되고, 집 안 주소는 집 안 주소로 물어 받은 것만 된다. */
export interface SiteStore {
  has(taskId: string, origin: string, reason: AskReason): boolean;
  allow(taskId: string, origin: string, reasons: readonly AskReason[]): void;
}

const DAY = 24 * 60 * 60 * 1000;
const TTL = { journal: 7 * DAY, tasks: 90 * DAY, tainted: 90 * DAY } as const;
type Shelf = keyof typeof TTL;

const name = (key: string): string => `${createHash('sha256').update(key, 'utf8').digest('hex')}.json`;
const NO_MARKS = { tainted: false, pcRead: false, released: undefined as string | undefined, sent: 0, sites: [] as string[], homeSites: [] as string[] };

/** 시각을 알 수 없으면 바뀐 것으로 본다. */
function changedSince(path: string, since: number): boolean {
  if (since === 0) return true;
  try {
    const s = statSync(path);
    return Math.max(s.mtimeMs, s.ctimeMs, s.birthtimeMs) >= since;
  } catch {
    return true;
  }
}

export class AgentState {
  readonly journal: Journal = {
    get: (key) => this.read('journal', key),
    put: (key, entry) => this.write('journal', key, entry),
  };

  readonly marks: MarkStore = {
    get: (taskId) => this.task(taskId),
    add: (taskId, marks: TaskMarks) => {
      const old = this.task(taskId);
      this.write('tasks', taskId, { ...old, tainted: old.tainted || marks.tainted, pcRead: old.pcRead || marks.pcRead, ...(marks.tabRead ? { tabRead: true } : {}), ...(marks.glanced ? { glanced: true } : {}), ...(marks.released ? { released: marks.released } : {}), ...(marks.secrets ? { secrets: true } : {}) });
    },
  };

  /** 폰이 푼 바깥 글. 일의 표시와 같은 기간 둔다: 지워지면 다시 묻는다. */
  readonly release: ReleaseStore = {
    get: () => this.read<Release>('tasks', 'release'),
    put: (release) => this.write('tasks', 'release', release),
  };

  /** 일마다 승인받은 사이트(origin). `homeSites` 는 집 안 주소로 물어 받은 것. */
  readonly sites: SiteStore = {
    has: (taskId, origin, reason) => {
      const task = this.task(taskId);
      return (reason === 'local_address' ? task.homeSites : task.sites).includes(origin);
    },
    allow: (taskId, origin, reasons) => {
      const old = this.task(taskId);
      const add = (list: string[]): string[] => (list.includes(origin) ? list : [...list, origin]);
      this.write('tasks', taskId, { ...old, sites: add(old.sites), homeSites: reasons.includes('local_address') ? add(old.homeSites) : old.homeSites });
    },
  };

  constructor(
    private readonly dir: string,
    private readonly now: () => number = Date.now,
  ) {
    for (const shelf of Object.keys(TTL) as Shelf[]) mkdirSync(join(dir, shelf), { recursive: true });
    this.prune();
  }

  prune(): void {
    for (const shelf of Object.keys(TTL) as Shelf[]) {
      for (const file of readdirSync(join(this.dir, shelf))) {
        const path = join(this.dir, shelf, file);
        let at = 0;
        try {
          at = (JSON.parse(readFileSync(path, 'utf8')) as { at: number }).at;
        } catch {
          // 쓰다 만 파일은 지운다.
        }
        if (this.now() - at >= TTL[shelf]) unlinkSync(path);
      }
    }
  }

  /** 오염된 일이 쓴 파일. 경로나 내용 해시가 맞으면 읽는 일도 오염된다. */
  recordTainted(path: string, content: Buffer): void {
    for (const key of this.taintKeys(path, content)) this.write('tainted', key, true);
  }

  /** 저장 대화상자가 적은 경로. 확장자가 없으면 프로그램이 붙일 확장자를 몰라 이름이 같은 파일을 모두 본다. */
  recordSaved(path: string): void {
    this.recordTainted(path, Buffer.alloc(0));
    if (!win32.extname(path)) this.write('tainted', `name:${path.toLowerCase()}`, true);
  }

  isTainted(path: string, content: Buffer): boolean {
    const keys = [...this.taintKeys(path, content), `name:${path.slice(0, path.length - win32.extname(path).length).toLowerCase()}`];
    return keys.some((key) => this.read('tainted', key) === true) || this.inTaintedTree(path);
  }

  /**
   * 파일마다 적을 수 없을 때: 폴더 아래에서 `since` 뒤에 바뀐 파일을 모두 기록된 것으로 본다(0 이면 모두).
   * 돌려주는 함수로 거둔다.
   */
  recordTaintedTree(folder: string, since: number): () => void {
    const key = `tree:${folder.toLowerCase()}`;
    const list = (): number[] => this.read<number[]>('tainted', key) ?? [];
    this.write('tainted', key, [...list(), since]);
    return () => {
      const rest = list();
      const at = rest.indexOf(since);
      if (at >= 0) rest.splice(at, 1);
      this.write('tainted', key, rest);
    };
  }

  private inTaintedTree(path: string): boolean {
    for (let dir = win32.dirname(path), last = path; dir !== last; last = dir, dir = win32.dirname(dir)) {
      const since = this.read<number[]>('tainted', `tree:${dir.toLowerCase()}`);
      if (since?.length && changedSince(path, Math.min(...since))) return true;
    }
    return false;
  }

  /** 일마다 보관함으로 보낸 파일 수. `limit` 에 닿았으면 false. */
  countSend(taskId: string, limit: number): boolean {
    const task = this.task(taskId);
    if (task.sent >= limit) return false;
    this.write('tasks', taskId, { ...task, sent: task.sent + 1 });
    return true;
  }

  private taintKeys(path: string, content: Buffer): string[] {
    const byPath = `path:${path.toLowerCase()}`;
    // 빈 파일의 해시는 모든 빈 파일을 오염시킨다.
    return content.length ? [byPath, `content:${createHash('sha256').update(content).digest('hex')}`] : [byPath];
  }

  private task(taskId: string): typeof NO_MARKS {
    return { ...NO_MARKS, ...this.read<Partial<typeof NO_MARKS>>('tasks', taskId) };
  }

  private read<T = never>(shelf: Shelf, key: string): T | undefined {
    try {
      return (JSON.parse(readFileSync(join(this.dir, shelf, name(key)), 'utf8')) as { value: T }).value;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
  }

  private write(shelf: Shelf, key: string, value: unknown): void {
    const path = join(this.dir, shelf, name(key));
    // 「시작」 기록이 꺼짐을 견뎌야 같은 요청을 다시 실행하지 않는다.
    writeFileSync(`${path}.tmp`, JSON.stringify({ at: this.now(), value }), { flush: true });
    renameSync(`${path}.tmp`, path);
  }
}
