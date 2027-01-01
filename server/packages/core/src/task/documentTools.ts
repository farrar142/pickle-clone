import { jsonSchema, tool, type JSONSchema7, type ModelMessage, type ToolSet } from 'ai';
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import type { AgentCall } from '@pickle/agent';
import { artifacts, messages } from '@pickle/db';
import { artifactsOfTask, inheritedMarks, userLocale, scanFile } from '@pickle/events';
import { sanitizeFileName } from '@pickle/storage';
import { launcherUrlOf } from '../base/config.js';
import type { FeatureDeps, TaskContext, TaskTools, WorkerFeature } from '../base/feature.js';
import { markTask, readNow } from '../base/marks.js';
import { fileNames, saveFile } from './artifacts.js';
import { makeFile, type MakeRequest } from './documentMaker.js';

export const MAKE_DOCUMENT = 'make_document';
export const APPEND_DOCUMENT = 'append_document';
export const READ_DOCUMENT = 'read_document';
const NAMES: readonly string[] = [MAKE_DOCUMENT, APPEND_DOCUMENT, READ_DOCUMENT];

/** 한 번의 호출에 실을 수 있는 본문 글자 수. 더 길면 출력 상한에 걸려 입력이 잘린다. */
export const CALL_CHARS = 20_000;

const MIME: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pdf: 'application/pdf',
};

const TABLE = { type: 'object' as const, properties: { header: { type: 'array' as const, items: { type: 'string' as const } }, rows: { type: 'array' as const, items: { type: 'array' as const, items: { type: ['string', 'number', 'boolean', 'null'] as Array<'string' | 'number' | 'boolean' | 'null'> } } } }, required: ['rows'] } satisfies JSONSchema7;
const BULLETS: JSONSchema7 = { type: 'array', items: { type: 'string' } };
const CONTENT: JSONSchema7 = {
  type: 'object',
  description: 'docx·pdf 는 blocks, pptx 는 slides, xlsx 는 sheets 를 채운다.',
  properties: {
    blocks: {
      type: 'array',
      items: {
        type: 'object',
        properties: { type: { type: 'string', enum: ['heading', 'paragraph', 'bullets', 'table'] }, level: { type: 'integer', minimum: 1, maximum: 3 }, text: { type: 'string' }, items: BULLETS, header: TABLE.properties.header, rows: TABLE.properties.rows },
        required: ['type'],
      },
    },
    slides: { type: 'array', description: '문서의 첫 슬라이드는 제목 장(제목과 한두 줄, 글머리표 없음)이고 부탁한 장 수에 든다.', items: { type: 'object', properties: { title: { type: 'string' }, text: { type: 'string' }, bullets: BULLETS, table: TABLE }, required: ['title'] } },
    sheets: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, rows: TABLE.properties.rows }, required: ['name', 'rows'] } },
  },
};

const ID: JSONSchema7 = { type: 'string', description: '문서 id' };

const TOOLS: ToolSet = {
  [MAKE_DOCUMENT]: tool({
    description: '워드(docx)·엑셀(xlsx)·PPT(pptx)·PDF 파일을 만들어 보관함에 남긴다. 글과 표만 담는다.',
    inputSchema: jsonSchema({ type: 'object', properties: { format: { type: 'string', enum: Object.keys(MIME) }, title: { type: 'string', description: '사용자가 읽을 문서 제목(밑줄 없이 띄어 쓴다). 파일 이름도 여기서 만든다.' }, content: CONTENT, baseId: { type: 'string', description: '고치는 원래 문서의 id. 먼저 read_document 로 읽어야 한다.' } }, required: ['format', 'title', 'content'] }),
  }),
  [APPEND_DOCUMENT]: tool({
    description: '이 작업에서 만든 문서 뒤에 내용을 이어 붙인다. 긴 문서를 나눠 만들 때 쓴다.',
    inputSchema: jsonSchema({ type: 'object', properties: { id: ID, content: CONTENT }, required: ['id', 'content'] }),
  }),
  [READ_DOCUMENT]: tool({
    description: '전에 만든 문서의 내용을 읽는다. 문서를 고치기 전에 쓴다.',
    inputSchema: jsonSchema({ type: 'object', properties: { id: ID }, required: ['id'] }),
  }),
};

const GUIDES = [
  '- 사용자가 워드·엑셀·PPT·PDF 로 달라고 하면 make_document 로 만듭니다. 형식을 말하지 않은 정리 결과는 지금처럼 md 파일로 남깁니다. 형식도 내용도 없이 「문서를 만들고 싶어」라고만 하면 어떤 형식에 무슨 내용인지 먼저 묻습니다.',
  '- 「한글 파일」(hwp)은 만들 수 없다고 말하고 워드로 만들지 묻습니다.',
  `- 한 번의 호출에 본문은 ${CALL_CHARS.toLocaleString('en')}자까지입니다. 길면 앞부분을 make_document 로 만들고 append_document 로 이어 붙입니다. 분량을 줄였으면 줄였다고 말합니다.`,
  '- 문서에는 글과 표만 담습니다. 그림·차트를 넣었다고 말하지 않습니다. 수식·매크로·외부 링크는 넣지 않고 합계는 계산한 값으로 적습니다. 암호는 걸 수 없습니다.',
  '- 만든 문서를 메신저로 대신 보내지 못합니다. 메일로 보내 달라면 propose_mail 이 있을 때 파일 이름을 attachmentIds 에 넣고, 없으면 보관함에서 직접 보내 달라고 말합니다.',
  '- 만든 문서를 고칠 때는 read_document 로 읽은 뒤 baseId 를 넣어 make_document 로 새 파일을 만듭니다. 첨부한 파일은 고칠 수 없습니다. 원래 서식·수식이 없는 새 파일이 된다고 말합니다.',
  '- 「시험용」 값으로 나온 결과는 문서에 요약하거나 옮겨 적지 않습니다.',
];

interface Doc {
  format: string;
  title: string;
  lang: string;
  content: Record<string, unknown>;
}

type Result = { ok: boolean; label: string; text: string };

const made = (text: string, label = '문서를 만들었어요'): Result => ({ ok: true, label, text });
const notMade = (text: string): Result => ({ ok: false, label: '문서를 만들지 못했어요', text });
const notRead = (text: string): Result => ({ ok: false, label: '문서를 읽지 못했어요', text });

const FAILURE = {
  too_big: '문서가 한도(글 10만 자, 슬라이드 30장, 시트 10개, 셀 5만 개)를 넘었다. 분량을 줄여 다시 만든다.',
  unsupported: '내용의 꼴이 형식에 맞지 않는다. docx·pdf 는 blocks, pptx 는 slides, xlsx 는 sheets 를 채워 다시 부른다.',
  failed: '만들지 못했다. 파일은 남지 않았다. 문서를 만들지 못했다고 말한다.',
};

/** 문서 안에 보이는 제목: 파일 이름처럼 쓴 것은 확장자를 떼고, 띄어쓰기 없이 밑줄로 이었으면 띄어 쓴다. */
const readable = (title: string, format: string): string => {
  const bare = title.replace(new RegExp(`\\.${format}$`, 'i'), '');
  return /\s/.test(bare) ? bare : bare.replace(/_+/g, ' ').trim() || title;
};

const marker = (id: string) => `[문서 ${id}]`;

function charsOf(value: unknown): number {
  if (typeof value === 'string') return value.length;
  if (value && typeof value === 'object') return Object.values(value).reduce<number>((sum, v) => sum + charsOf(v), 0);
  return 0;
}

/** jsonb 는 키 순서를 바꾼다. */
const canonical = (v: unknown): string =>
  JSON.stringify(v, (_, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

function contentOf(value: unknown): Record<string, unknown> | null {
  let v = value;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** 이 작업에서 그 문서를 읽었다. */
function wasRead(seen: readonly ModelMessage[], id: string): boolean {
  return seen.some(
    (m) => m.role === 'tool' && m.content.some((p) => p.type === 'tool-result' && p.toolName === READ_DOCUMENT && p.output.type === 'text' && p.output.value.startsWith(marker(id))),
  );
}

type Sheet = { name: string; rows: unknown[][] };

/** 뒤에 잇는다. 같은 이름의 시트는 행을 잇고 되풀이한 머리 행은 버린다. */
function appended(base: Record<string, unknown>, more: Record<string, unknown>): Record<string, unknown> {
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  const out: Record<string, unknown> = { ...base };
  for (const key of ['blocks', 'slides']) if (key in base || key in more) out[key] = [...list(base[key]), ...list(more[key])];
  if ('sheets' in base || 'sheets' in more) {
    const sheets = (list(base.sheets) as Sheet[]).map((s) => ({ ...s }));
    for (const next of list(more.sheets) as Sheet[]) {
      const same = sheets.find((s) => s.name === next.name);
      if (!same) sheets.push(next);
      else {
        const rows = list(next.rows) as unknown[][];
        same.rows = [...same.rows, ...(canonical(rows[0]) === canonical(same.rows[0]) ? rows.slice(1) : rows)];
      }
    }
    out.sheets = sheets;
  }
  return out;
}

async function documentOf(deps: FeatureDeps, userId: string, id: unknown) {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await deps.db.select().from(artifacts).where(and(eq(artifacts.id, id), eq(artifacts.userId, userId), isNotNull(artifacts.document), isNull(artifacts.deletedAt)));
  return row ?? null;
}

function documentTasks(url: string, send: typeof fetch, deps: FeatureDeps, ctx: TaskContext): TaskTools {
  const { db, redis } = deps;
  const store = deps.store!;
  const { userId, taskId } = ctx;
  const build = (request: MakeRequest) => makeFile(url, request, send);

  async function make(input: Record<string, unknown>, seen: readonly ModelMessage[]): Promise<Result> {
    const format = String(input.format ?? '');
    const content = contentOf(input.content);
    if (!Object.hasOwn(MIME, format) || !content) return notMade(FAILURE.unsupported);
    if (charsOf(content) > CALL_CHARS) return notMade(`한 번에 ${CALL_CHARS}자를 넘었다. 앞부분만으로 만든 뒤 append_document 로 이어 붙인다.`);
    const title = typeof input.title === 'string' ? input.title.trim().slice(0, 80) : '';
    // 제목에 이름으로 남길 글자가 하나도 없으면 `file` 이 되지 않게 `문서` 로 한다.
    let stem = sanitizeFileName(title) === 'file' ? '문서' : title;
    let taken: string[] = [];
    if (input.baseId !== undefined && input.baseId !== null && input.baseId !== '') {
      const base = await documentOf(deps, userId, input.baseId);
      if (!base || !wasRead(seen, base.id)) return notMade('baseId 의 문서를 이 작업에서 읽지 않았다. read_document 로 먼저 읽고 다시 만든다.');
      // 고친 파일은 원래 이름에 번호를 붙인다(`이름-2.docx`).
      stem = base.name.replace(/\.[^.]+$/, '').replace(/-\d+$/, '');
      taken = (await db.select({ name: artifacts.name }).from(artifacts).where(eq(artifacts.userId, userId))).map((a) => a.name);
    }
    const document: Doc = { format, title: readable(title || stem, format), lang: await userLocale(db, userId), content };
    // 작업을 다시 돌려도 같은 파일이 두 번 남지 않는다.
    const done = (await artifactsOfTask(db, taskId)).find((a) => a.document && canonical(a.document) === canonical(document));
    if (done) return made(`${marker(done.id)} ${done.name} 은 이미 만들어 보관함에 있다.`);
    const file = await build(document);
    if (!file.ok) return notMade(FAILURE[file.code]);
    const [name] = fileNames([`${stem.replace(/[\\/]/g, ' ')}.${format}`], taken);
    const art = await saveFile({ db, redis, store, userId, taskId, name: name!, mime: MIME[format]!, data: file.data, document });
    return made(`${marker(art.id)} ${art.name} 을 만들어 보관함에 남겼다.`);
  }

  async function append(input: Record<string, unknown>): Promise<Result> {
    const row = await documentOf(deps, userId, input.id);
    if (!row || row.taskId !== taskId) return notMade('이 작업에서 만든 문서에만 이어 붙일 수 있다. 전에 만든 문서는 read_document 로 읽고 baseId 로 새 파일을 만든다.');
    const more = contentOf(input.content);
    if (!more) return notMade(FAILURE.unsupported);
    if (charsOf(more) > CALL_CHARS) return notMade(`한 번에 ${CALL_CHARS}자를 넘었다. 나눠서 이어 붙인다.`);
    const before = row.document as Doc;
    const document: Doc = { ...before, content: appended(before.content, more) };
    const file = await build(document);
    if (!file.ok) return notMade(`${FAILURE[file.code]} ${row.name} 은 앞 내용 그대로다.`);
    if (row.tainted) await markTask(db, taskId, await readNow(db));
    await store.put(row.objectKey, file.data, row.mime);
    const size = file.data.byteLength;
    const scan = await scanFile(file.data, row.name);
    const [kept] = await db.update(artifacts).set({ document, size, scan, ...(await inheritedMarks(db, taskId, row)) }).where(and(eq(artifacts.id, row.id), isNull(artifacts.deletedAt))).returning({ id: artifacts.id });
    if (!kept) {
      // 만드는 사이에 지웠다: 방금 올린 객체를 거둔다.
      await store.delete(row.objectKey);
      return notMade(`${row.name} 은 지운 파일이다.`);
    }
    await db
      .update(messages)
      .set({ body: { artifactId: row.id, name: row.name, mime: row.mime, size } })
      .where(and(eq(messages.userId, userId), eq(messages.clientId, `task-file:${taskId}:${row.name}`)));
    return made(`${marker(row.id)} ${row.name} 에 이어 붙였다.`);
  }

  async function read(input: Record<string, unknown>): Promise<Result> {
    const row = await documentOf(deps, userId, input.id);
    if (!row) return notRead('그 id 의 만든 문서가 없다. 첨부하거나 올린 파일은 고칠 수 없다.');
    if (row.tainted) await markTask(db, taskId, await readNow(db));
    return { ok: true, label: '문서를 읽었어요', text: `${marker(row.id)} ${row.name}\n${JSON.stringify(row.document)}` };
  }

  return {
    tools: TOOLS,
    ownsTime: [MAKE_DOCUMENT, APPEND_DOCUMENT],
    async run(call: AgentCall, seen: readonly ModelMessage[] = []) {
      const input = (call.input && typeof call.input === 'object' ? call.input : {}) as Record<string, unknown>;
      try {
        if (call.name === READ_DOCUMENT) return await read(input);
        return await (call.name === APPEND_DOCUMENT ? append(input) : make(input, seen));
      } catch (e) {
        console.error('[worker] 문서 도구 실패', { tool: call.name, taskId }, e instanceof Error ? e.name : 'error');
        return call.name === READ_DOCUMENT ? notRead('읽지 못했다.') : notMade(FAILURE.failed);
      }
    },
  };
}

/**
 * 최근에 만든 문서. 「아까 만든 거」가 가리키는 id 를 여기서 찾는다.
 * 표시 있는 문서는 이름(바깥 글일 수 있다) 없이 형식만 싣는다: 표시는 읽거나 고칠 때만 붙는다.
 */
async function recent(deps: FeatureDeps, userId: string) {
  const rows = await deps.db
    .select({ id: artifacts.id, name: artifacts.name, tainted: artifacts.tainted })
    .from(artifacts)
    .where(and(eq(artifacts.userId, userId), isNotNull(artifacts.document), isNull(artifacts.deletedAt)))
    .orderBy(desc(artifacts.createdAt))
    .limit(5);
  const listed = rows.map((r) => `${marker(r.id)} ${r.tainted ? `(${r.name.split('.').at(-1)})` : r.name}`);
  return rows.length ? [`- 최근에 만든 문서(새 것부터): ${listed.join(', ')}`] : [];
}

/**
 * 문서 도구(`make_document`·`append_document`·`read_document`, 명세 18 §3). 풀이기와 작업 컴퓨터가 있는 서버에만 있고
 * 문서는 작업에서만 만든다: 대화 차례에서 부르면 작업으로 넘긴다.
 */
export function documentFeatureOf(env: NodeJS.ProcessEnv, send: typeof fetch = fetch): WorkerFeature {
  const url = env.EXTRACTOR_URL?.trim();
  const on = (deps: FeatureDeps): boolean => !!url && !!launcherUrlOf(env) && !!deps.store;
  return {
    name: 'documents',
    chatTools: async (deps, ctx) => {
      if (!on(deps)) return null;
      const guides = await recent(deps, ctx.userId);
      return {
        tools: TOOLS,
        guides: [...GUIDES, ...guides], plain: guides.length === 0,
        startsTask: [...NAMES],
        run: async (calls) => calls.map((call) => ({ call, ok: false, text: '문서는 작업에서 만든다. 지금은 만들지 않았다. 만들었다고 말하지 않는다.' })),
      };
    },
    taskTools: async (deps, ctx) => {
      if (!on(deps)) return null;
      const tasks = documentTasks(url!, send, deps, ctx);
      const lines = await recent(deps, ctx.userId);
      return { ...tasks, guides: [...GUIDES, ...lines], plain: lines.length === 0 };
    },
  };
}

export const documentFeature: WorkerFeature = documentFeatureOf(process.env);
