// PC 에만 있는 화면 다루기 스위치와 최근에 다룬 프로그램(명세 10 §5). 서버가 바꾸는 길은 없다.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface RecentApp {
  appId: string;
  name: string;
  at: number;
}

/** 확장 팝업에 보이는 화면 다루기의 상태. */
export interface PopupScreen {
  on: boolean;
  /** 허락한 프로그램의 수. */
  grants: number;
  recent: Array<{ name: string; at: number }>;
}

const RECENT = 5;

export class ScreenSettings {
  private readonly file: string;

  constructor(private readonly dir: string) {
    this.file = join(dir, 'screen.json');
  }

  /** 파일이 없으면 켜짐, 깨졌으면 꺼짐. */
  read(): { on: boolean; recent: RecentApp[] } {
    try {
      const { on, recent } = JSON.parse(readFileSync(this.file, 'utf8')) as { on?: unknown; recent?: unknown };
      return { on: on === true, recent: Array.isArray(recent) ? (recent as RecentApp[]) : [] };
    } catch (error) {
      return { on: (error as NodeJS.ErrnoException).code === 'ENOENT', recent: [] };
    }
  }

  setOn(on: boolean): void {
    this.write({ ...this.read(), on });
  }

  note(app: RecentApp): void {
    const { on, recent } = this.read();
    this.write({ on, recent: [app, ...recent.filter((r) => r.appId !== app.appId)].slice(0, RECENT) });
  }

  private write(value: { on: boolean; recent: RecentApp[] }): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(value));
    renameSync(`${this.file}.tmp`, this.file);
  }
}
