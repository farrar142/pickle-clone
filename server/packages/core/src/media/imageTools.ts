import { jsonSchema, tool, type ToolSet } from 'ai';
import { and, eq, isNull } from 'drizzle-orm';
import { stepLabel } from '@pickle/computer';
import { artifacts } from '@pickle/db';
import { launcherUrlOf } from '../base/config.js';
import type { FeatureDeps, WorkerFeature } from '../base/feature.js';
import { fileNames, saveFile } from '../base/savedFile.js';
import { imageGenerator } from './index.js';
import { STUB_IMAGE_MARK } from './providers/imageStub.js';
import { postMessage, userLocale } from '@pickle/events';

export const MAKE_IMAGE = 'make_image';
export const EDIT_IMAGE = 'edit_image';
export const NO_IMAGE_GUIDE = '그림은 지금 만들거나 고치지 못한다. 다른 방법으로 대신하지 않는다';
const GUIDE = `그림을 만들어 달라면 ${MAKE_IMAGE} 를 부른다. 가진 사진·그림을 고쳐 달라면 ${EDIT_IMAGE} 를 부른다. fileId 는 「[첨부] 이름 (id)」의 id 다. 고칠 그림이 첨부돼 있지 않으면 첨부해 달라고 말한다. 만들거나 고친 그림은 채팅과 보관함에 저절로 올라가고 원래 그림은 그대로 남는다. 영상과 음악은 만들지 못한다.`;
const FAILED = '그림을 만들지 못했다. 「지금은 만들 수 없어요」라고 답한다.';
const NOT_EDITED = '그림을 고치지 못했다. 「지금은 고칠 수 없어요」라고 답한다.';
const NO_SOURCE = '고칠 그림을 찾지 못했다. fileId 는 첨부한 사진·그림의 id 여야 한다. 고칠 그림을 첨부해 달라고 말한다.';
/** 제공자에게 넘기는 원래 그림의 크기. */
const SOURCE_BYTES = 20 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FILE_NAME = { ko: '그림', en: 'image', ja: '画像' } as const;

const tools: ToolSet = {
  [MAKE_IMAGE]: tool({
    description: '그림 한 장을 만든다.',
    inputSchema: jsonSchema<{ prompt: string }>({ type: 'object', properties: { prompt: { type: 'string', description: '그릴 것' } }, required: ['prompt'], additionalProperties: false }),
  }),
  [EDIT_IMAGE]: tool({
    description: '가진 사진·그림 한 장을 말대로 고쳐 새 파일을 만든다.',
    inputSchema: jsonSchema<{ fileId: string; prompt: string }>({ type: 'object', properties: { fileId: { type: 'string', description: '고칠 그림의 id' }, prompt: { type: 'string', description: '어떻게 고칠지' } }, required: ['fileId', 'prompt'], additionalProperties: false }),
  }),
};

/** 고칠 수 있는 원래 그림: 사용자가 말에 붙여 올렸거나 이 작업에서 만든 것. 지웠거나 위험하다고 본 파일은 아니다. */
async function sourceOf(db: FeatureDeps['db'], userId: string, taskId: string, id: unknown) {
  if (typeof id !== 'string' || !UUID.test(id)) return null;
  const [row] = await db.select().from(artifacts).where(and(eq(artifacts.id, id), eq(artifacts.userId, userId), isNull(artifacts.deletedAt)));
  const mine = row && ((row.clientId !== null && row.messageId !== null) || row.taskId === taskId);
  return mine && row.mime.startsWith('image/') && row.scan !== 'flagged' && row.size <= SOURCE_BYTES ? row : null;
}

export function imageFeatureOf(env: NodeJS.ProcessEnv): WorkerFeature {
  const generator = () => imageGenerator(env);
  return {
    name: 'image',
    async chatTools(deps) {
      const ready = generator() && launcherUrlOf(env) && deps.store;
      return {
        tools: ready ? tools : {},
        guides: [ready ? GUIDE : NO_IMAGE_GUIDE], plain: true,
        ...(ready ? { startsTask: [MAKE_IMAGE, EDIT_IMAGE] } : {}),
        run: async (calls) => calls.map((call) => ({ call, ok: false, text: '그림은 작업에서 만든다.' })),
      };
    },
    async taskTools(deps, { userId, taskId }) {
      const images = generator();
      const { db, redis, store } = deps;
      if (!images || !store) return null;
      return {
        tools,
        ownsTime: [MAKE_IMAGE, EDIT_IMAGE],
        guides: [GUIDE], plain: true,
        async run(call) {
          const done = (ok: boolean, text: string) => ({ ok, label: stepLabel(call.name, call.input, { failed: !ok }), text });
          const input = (call.input ?? {}) as { prompt?: unknown; fileId?: unknown };
          const prompt = input.prompt;
          if (typeof prompt !== 'string' || !prompt.trim()) return done(false, 'prompt 가 비었다.');
          const editing = call.name === EDIT_IMAGE;
          const source = editing ? await sourceOf(db, userId, taskId, input.fileId) : null;
          if (editing && !source) return done(false, NO_SOURCE);
          let made;
          try {
            if (source) {
              const bytes = await store.get(source.objectKey);
              if (!bytes) return done(false, NO_SOURCE);
              made = await images.edit({ prompt, image: { bytes, mime: source.mime } });
            } else made = await images.generate({ prompt });
          } catch (e) {
            console.warn(JSON.stringify({ level: 'warn', event: 'image_not_made', taskId, error: e instanceof Error ? e.name : typeof e }));
            return done(false, source ? NOT_EDITED : FAILED);
          }
          const ext = made.mime.split('/')[1] ?? 'png';
          let name = `${FILE_NAME[await userLocale(db, userId)]}.${ext}`;
          if (source) {
            // 고친 그림은 원래 이름에 번호를 붙인 새 파일이다. 원래 파일은 두고 표시는 물려받는다.
            const taken = (await db.select({ name: artifacts.name }).from(artifacts).where(eq(artifacts.userId, userId))).map((a) => a.name);
            const plain = `${source.name.replace(/\.[^.]+$/, '').replace(/-\d+$/, '')}.${ext}`;
            // 형식이 바뀌어도 고친 것임이 이름에 보이게 늘 번호를 붙인다.
            [name] = fileNames([plain], [...taken, plain]) as [string];
          }
          const art = await saveFile({ db, redis, store, userId, taskId, name, mime: made.mime, data: made.bytes, ...(source?.tainted ? { tainted: true } : {}) });
          const marked = `[그림 ${art.id}] 「${art.name}」`;
          if (!images.stub) return done(true, `${marked}을 ${source ? '고쳐' : '만들어'} 채팅과 보관함에 올렸다.`);
          await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text: STUB_IMAGE_MARK }, clientId: `task-file:${taskId}:${art.name}:stub` });
          return done(true, `${marked}은 단색 시험용 파일이다. 부탁한 그림은 ${source ? '고쳐지지' : '그려지지'} 않았다. 만들었다거나 무엇이 그려졌다고 말하지 않고, 실제 그림 ${source ? '고치기' : '만들기'}는 아직 연결되지 않았다고만 말한다. 잠시 뒤 다시 부탁하면 된다고 말하지 않는다.`);
        },
      };
    },
  };
}

export const imageFeature = imageFeatureOf(process.env);
