// `parseScript.ts` 의 PowerShell 이 `Parser.ParseInput` 의 나무에서 옮겨 적는 것. 여기에 없는 마디는 `other` 다.

export type Arg =
  | { t: 'str'; v: string; quoted: boolean }
  | { t: 'num'; v: string }
  | { t: 'const'; v: 'true' | 'false' | 'null' }
  /** `value` 는 `-Name:값` 으로 붙여 쓴 것만. */
  | { t: 'param'; name: string; value?: Arg }
  | { t: 'list'; items: Arg[] }
  | { t: 'other'; type: string };

export type Redirect = { t: 'file'; target: Arg; append: boolean } | { t: 'merge' };

export type Element =
  | { t: 'command'; op: 'none' | 'other'; name: string | null; start: number; end: number; args: Arg[]; redirects: Redirect[] }
  | { t: 'value'; value: Arg; redirects: Redirect[] }
  | { t: 'other'; type: string };

export type Statement = { t: 'pipeline'; elements: Element[] } | { t: 'other'; type: string };

export interface ParsedCommand {
  /** 구문 오류 수. */
  errors: number;
  statements: Statement[];
  /** 나무 어디든 글자 그대로 적힌 글. 분류하지 못하는 명령에서도 비밀 경로를 거른다. */
  literals: string[];
}
