import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

// 저장소 뿌리의 schema/ 를 읽는다(src·dist 어느 쪽에서도 네 단계 위). 이미지에는 schema/ 가 같이 들어간다.
export const schemaDir = new URL('../../../../schema/', import.meta.url);

function load(name: string): object {
  return JSON.parse(readFileSync(new URL(name, schemaDir), 'utf8')) as object;
}

export function createAjv(): Ajv2020 {
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false, strictRequired: false });
  (addFormats as unknown as (a: Ajv2020) => void)(ajv);
  return ajv;
}

const ajv = createAjv();
export const uiBundleSchema = load('ui-bundle.v1.schema.json');
export const eventsSchema = load('events.v1.schema.json');
export const validateBundleSchema = ajv.compile(uiBundleSchema);
export const validateEventSchema = ajv.compile(eventsSchema);
