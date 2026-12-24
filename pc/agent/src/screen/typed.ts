// 어느 프로그램에 글을 적었는지의 기억(명세 10 §7 「이름을 모름」). 서버의 작업 번호와 상관없이 PC 가 신원별로 갖는다.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const TYPED_MEMORY_MS = 60 * 60 * 1000;

export class TypedMemory {
  private readonly file: string;

  constructor(
    private readonly dir: string,
    private readonly now: () => number = Date.now,
  ) {
    this.file = join(dir, 'typed.json');
  }

  note(appId: string): void {
    const fresh = Object.entries(this.read()).filter(([, at]) => this.now() - at < TYPED_MEMORY_MS);
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.file, JSON.stringify({ ...Object.fromEntries(fresh), [appId]: this.now() }));
  }

  recent(appId: string): boolean {
    const at = this.read()[appId];
    return at !== undefined && this.now() - at < TYPED_MEMORY_MS;
  }

  private read(): Record<string, number> {
    try {
      return JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, number>;
    } catch {
      return {};
    }
  }
}
