import { jsonSchema, tool, type ToolSet } from 'ai';
import { stepLabel } from '@pickle/computer';
import { launcherUrlOf } from '../base/config.js';
import type { WorkerFeature } from '../base/feature.js';
import { saveFile } from '../base/savedFile.js';
import { imageGenerator } from './index.js';
import { STUB_IMAGE_MARK } from './providers/imageStub.js';
import { postMessage, userLocale } from '@pickle/events';

export const MAKE_IMAGE = 'make_image';
export const NO_IMAGE_GUIDE = '그림은 지금 못 만든다. 다른 방법으로 대신하지 않는다';
const GUIDE = `그림을 만들어 달라면 ${MAKE_IMAGE} 를 부른다. 만든 그림은 채팅과 보관함에 저절로 올라간다.`;
const FAILED = '그림을 만들지 못했다. 「지금은 만들 수 없어요」라고 답한다.';

const FILE_NAME = { ko: '그림', en: 'image', ja: '画像' } as const;

const tools: ToolSet = {
  [MAKE_IMAGE]: tool({
    description: '그림 한 장을 만든다.',
    inputSchema: jsonSchema<{ prompt: string }>({ type: 'object', properties: { prompt: { type: 'string', description: '그릴 것' } }, required: ['prompt'], additionalProperties: false }),
  }),
};

export function imageFeatureOf(env: NodeJS.ProcessEnv): WorkerFeature {
  const generator = () => imageGenerator(env);
  return {
    name: 'image',
    async chatTools(deps) {
      const ready = generator() && launcherUrlOf(env) && deps.store;
      return {
        tools: ready ? tools : {},
        guides: [ready ? GUIDE : NO_IMAGE_GUIDE], plain: true,
        ...(ready ? { startsTask: [MAKE_IMAGE] } : {}),
        run: async (calls) => calls.map((call) => ({ call, ok: false, text: '그림은 작업에서 만든다.' })),
      };
    },
    async taskTools(deps, { userId, taskId }) {
      const images = generator();
      const { db, redis, store } = deps;
      if (!images || !store) return null;
      return {
        tools,
        ownsTime: [MAKE_IMAGE],
        guides: [GUIDE], plain: true,
        async run(call) {
          const done = (ok: boolean, text: string) => ({ ok, label: stepLabel(call.name, call.input, { failed: !ok }), text });
          const prompt = (call.input as { prompt?: unknown } | null)?.prompt;
          if (typeof prompt !== 'string' || !prompt.trim()) return done(false, 'prompt 가 비었다.');
          let made;
          try {
            made = await images.generate({ prompt });
          } catch (e) {
            console.warn(JSON.stringify({ level: 'warn', event: 'image_not_made', taskId, error: e instanceof Error ? e.name : typeof e }));
            return done(false, FAILED);
          }
          const art = await saveFile({ db, redis, store, userId, taskId, name: `${FILE_NAME[await userLocale(db, userId)]}.${made.mime.split('/')[1] ?? 'png'}`, mime: made.mime, data: made.bytes });
          if (!images.stub) return done(true, `「${art.name}」을 만들어 채팅과 보관함에 올렸다.`);
          await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text: STUB_IMAGE_MARK }, clientId: `task-file:${taskId}:${art.name}:stub` });
          return done(true, `「${art.name}」은 단색 시험용 파일이다. 부탁한 그림은 그려지지 않았다. 만들었다거나 무엇이 그려졌다고 말하지 않고, 실제 그림 만들기는 아직 연결되지 않았다고만 말한다. 잠시 뒤 다시 부탁하면 된다고 말하지 않는다.`);
        },
      };
    },
  };
}

export const imageFeature = imageFeatureOf(process.env);
