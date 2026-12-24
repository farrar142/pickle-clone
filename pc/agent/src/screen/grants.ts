// 프로그램 허락 목록(명세 10 §5). PC 에만 있다. 파일이 없거나 깨졌으면 허락이 없는 것으로 본다.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appId, type AppGrantCard, type PcAppView } from '@pickle/pc-protocol';

interface Grant extends PcAppView {
  grantedAt: number;
  /** 허락을 받은 등록. 다시 등록하면 앞의 허락은 없는 것이다. */
  pcId?: string;
}

export class AppGrants {
  private readonly file: string;

  constructor(
    private readonly dir: string,
    private readonly now: () => number = Date.now,
    private readonly pcId?: string,
  ) {
    this.file = join(dir, 'apps.json');
  }

  has(id: string): boolean {
    return this.read().some((g) => g.appId === id);
  }

  list(): PcAppView[] {
    return this.read().map(({ appId, name, publisher, location }) => ({ appId, name, publisher, location }));
  }

  /** 폰이 서명한 카드의 값만 적는다. */
  add({ app, name, publisher, location }: AppGrantCard): void {
    const id = appId(app);
    this.write([...this.read().filter((g) => g.appId !== id), { appId: id, name, publisher, location, grantedAt: this.now(), ...(this.pcId ? { pcId: this.pcId } : {}) }]);
  }

  revoke(id: string): void {
    this.write(this.read().filter((g) => g.appId !== id));
  }

  clear(): void {
    this.write([]);
  }

  private read(): Grant[] {
    try {
      const list = JSON.parse(readFileSync(this.file, 'utf8')) as Grant[];
      return Array.isArray(list) && list.every((g) => typeof g?.appId === 'string') ? list.filter((g) => g.pcId === this.pcId) : [];
    } catch {
      return [];
    }
  }

  private write(list: Grant[]): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(list));
    renameSync(`${this.file}.tmp`, this.file);
  }
}
