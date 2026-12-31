// `pc_run` 의 실행(명세 08 §10·§13). 허락은 `PcRuntime` 이 끝낸 뒤에 여기로 온다.
import { PC_LIMITS } from '@pickle/pc-protocol';
import type { Execute } from '@pickle/pc-protocol/agent';
import { maskOutput } from '../files/mask.js';
import type { AgentState } from '../state/agentState.js';
import { MODULES, rewrite } from './classify.js';
import { analyzeCommand, type CommandDeps } from './judge.js';
import { content, movedFiles, record, watchFolder } from './record.js';
import { runCommand, windowsPowerShell, type Ran } from './powershell.js';

/** 모델에 가는 출력의 앞뒤 글자 수를 합친 것. */
export const OUTPUT_CHARS = 20_000;

export interface RunExecutorDeps extends CommandDeps {
  state: AgentState;
  /** 「인터넷에서 받음」 표시가 있는 파일. */
  downloaded(path: string): Promise<boolean>;
  exe?: string;
  run?: typeof runCommand;
}

export function createRunExecutor(deps: RunExecutorDeps): Execute {
  const run = deps.run ?? runCommand;

  return async (call, { signal, tainted, approved, mask }) => {
    const command = String(call.input.command);
    const cwd = call.input.cwd === undefined ? undefined : String(call.input.cwd);
    const found = await analyzeCommand(command, cwd, deps);
    const fail = (text: string) => ({ ok: false, output: { text } });
    if (found.kind === 'block') return fail(found.reason);
    // 확인한 승인이 없으면 판정이 「바로」였던 것이다. 그 사이에 달라졌으면 하지 않는다.
    const direct = approved === undefined;
    if (direct && found.reasons.length) return fail('확인한 뒤에 대상이 달라졌어요.');

    // 읽는 파일의 표시는 실행하기 전에 본다(명령이 지우거나 옮길 수 있다).
    const fromOutside = async (paths: string[]): Promise<boolean> => {
      for (const path of paths) if (deps.state.isTainted(path, await content(path)) || (await deps.downloaded(path))) return true;
      return false;
    };
    const outside = found.unknownOutput || (await fromOutside(found.reads));
    // 복사·옮기기의 원본은 일을 오염시키지 않지만, 새 이름에는 기록이 따라간다.
    const carried = await fromOutside(found.carries);
    // 바깥 글을 이번에 읽었으면 그 일이 쓴 파일도 기록한다(§10).
    const written = tainted || outside || carried ? [...found.creates] : [];
    for (const move of found.moves) written.push(...(await movedFiles(deps.state, move, tainted || outside)));
    // 가르는 동안 멈췄으면 띄우지 않는다.
    const stopped = () => fail('멈췄어요.');
    if (signal.aborted) return stopped();
    // 도는 중에 프로그램이 죽어도 남게 경로를 먼저 적고, 끝난 뒤 내용을 더한다.
    for (const path of written) deps.state.recordTainted(path, Buffer.alloc(0));
    const watch = found.unknownOutput ? await watchFolder(deps.state, found.folder) : null;
    // 띄우지 않고 나가면 감시를 거둔다. 남기면 뒤에 사용자가 만든 파일까지 바깥 글이 된다.
    if (signal.aborted) {
      watch?.cancel();
      return stopped();
    }

    const timeout = Number(call.input.timeout ?? PC_LIMITS.defaultTimeoutSeconds);
    // 던지는 것은 띄우지 못한 때뿐이다.
    const ran = await run(direct ? rewrite(command, found.rewrites, deps.systemRoot) : command, {
      exe: deps.exe ?? windowsPowerShell(deps.systemRoot),
      cwd: found.folder,
      timeoutMs: timeout * 1000,
      signal,
      locked: direct,
      modules: MODULES,
      // 비밀 값은 이 명령의 환경 변수로만 넣는다.
      ...(call.env ? { env: { ...process.env, ...call.env } } : {}),
    }).catch((e: unknown) => {
      watch?.cancel();
      throw e;
    });
    await record(deps.state, written);
    await watch?.compare();

    return {
      ok: ran.code === 0,
      output: { text: report(ran, timeout, mask), ...(ran.truncated ? { truncated: true } : {}) },
      tainted: outside,
      pcRead: found.showsFiles,
    };
  };
}

const CUT_MARGIN = 64 * 1024;

function report(ran: Ran, timeout: number, mask?: (text: string) => string): string {
  // 가린 뒤에 자른다: 자른 자리에 걸친 비밀이 남지 않는다.
  // 1MB 에서 잘린 자리의 값 조각은 가릴 수 없어 끝을 더 버린다.
  const output = ran.truncated && mask ? ran.output.subarray(0, -CUT_MARGIN) : ran.output;
  let text = maskOutput((mask ?? ((t: string) => t))(decodeOutput(output).replaceAll('\r\n', '\n').trimEnd()));
  if (text.length > OUTPUT_CHARS) {
    const half = OUTPUT_CHARS / 2;
    text = `${text.slice(0, half).toWellFormed()}\n…(가운데 ${text.length - OUTPUT_CHARS}자를 줄였어요)…\n${text.slice(-half).toWellFormed()}`;
  }
  const notes = [
    ran.truncated ? '(출력이 1MB 를 넘어 뒤를 버렸어요.)' : '',
    ran.timedOut ? `(${timeout}초가 지나 끝냈어요.)` : ran.code ? `(끝난 코드 ${ran.code})` : '',
  ].filter(Boolean);
  return [text, ...notes].filter(Boolean).join('\n');
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/**
 * PowerShell 5.1 은 `-EncodedCommand` 로 돌면 `-OutputFormat Text` 여도 stderr 의 오류를 CLIXML 로 적는다.
 * 오류·경고의 글만 남기고 진행 표시 같은 객체는 버린다.
 */
export function plainStreams(text: string): string {
  if (!text.includes('#< CLIXML')) return text;
  return text
    .replace(/#< CLIXML\r?\n/g, '')
    .replace(/<Objs Version="[\d.]+" xmlns="http:\/\/schemas\.microsoft\.com\/powershell\/2004\/04">.*?<\/Objs>/g, (xml) =>
      Array.from(xml.matchAll(/<S S="[^"]*">([^<]*)<\/S>/g), (m) => m[1]!)
        .join('')
        .replace(/&(lt|gt|amp|quot|apos);/g, (_, name: string) => ENTITIES[name]!)
        .replace(/_x([0-9A-Fa-f]{4})_/g, (_, code: string) => String.fromCharCode(parseInt(code, 16))),
    );
}

/** UTF-8. 콘솔의 코드 페이지를 따르지 않는 프로그램의 줄은 CP949 로 읽는다. */
export function decodeOutput(output: Buffer): string {
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const korean = new TextDecoder('euc-kr');
  const lines: string[] = [];
  for (let start = 0; start <= output.length; ) {
    const end = output.indexOf(10, start);
    const line = output.subarray(start, end < 0 ? output.length : end);
    try {
      lines.push(utf8.decode(line));
    } catch {
      lines.push(korean.decode(line));
    }
    if (end < 0) break;
    start = end + 1;
  }
  return plainStreams(lines.join('\n'));
}
