import { imageStub } from './providers/imageStub.js';
import { readerStub } from './providers/readerStub.js';
import type { ImageGenerator, MediaReader } from './types.js';

export type { ImageGenerator, MediaReader } from './types.js';

/** 환경값의 이름마다 하나. 제공자를 더하면 여기에 이름을 더한다. */
const IMAGE: Record<string, (env: NodeJS.ProcessEnv) => ImageGenerator | null> = { stub: imageStub };
const READER: Record<string, (env: NodeJS.ProcessEnv) => MediaReader | null> = { stub: readerStub };

const pick = <T>(all: Record<string, (env: NodeJS.ProcessEnv) => T | null>, name: string | undefined, env: NodeJS.ProcessEnv): T | null => {
  const key = name?.trim() ?? '';
  return Object.hasOwn(all, key) ? all[key]!(env) : null;
};

/** 없으면(값 없음·`none`·모르는 이름) null. */
export const imageGenerator = (env: NodeJS.ProcessEnv = process.env): ImageGenerator | null => pick(IMAGE, env.IMAGE_PROVIDER, env);
export const mediaReader = (env: NodeJS.ProcessEnv = process.env): MediaReader | null => pick(READER, env.MEDIA_READER_PROVIDER, env);
