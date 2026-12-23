import { readFileSync } from 'node:fs';
import { schemaDir } from '../src/index.js';

export function fixture<T>(rel: string): T {
  return JSON.parse(readFileSync(new URL(`fixtures/${rel}`, schemaDir), 'utf8')) as T;
}

export const fixtureText = (rel: string): string => readFileSync(new URL(`fixtures/${rel}`, schemaDir), 'utf8');
