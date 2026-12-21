import { describe, expect, it } from 'vitest';
import { CLIENT_EVENT_TYPES, eventsSchema, isValidWireMessage, SERVER_EVENT_TYPES } from '../src/index.js';
import { fixture } from './fixtures.js';

const { valid, invalid } = fixture<{
  valid: { name: string; message: unknown }[];
  invalid: { name: string; message: unknown }[];
}>('events/events.json');

describe('events.v1 스키마', () => {
  it.each(valid)('통과: $name', (c) => expect(isValidWireMessage(c.message)).toBe(true));
  it.each(invalid)('거부: $name', (c) => expect(isValidWireMessage(c.message)).toBe(false));

  it('서버 타입 목록과 스키마가 어긋나지 않는다', () => {
    const defs = (eventsSchema as { $defs: Record<string, { oneOf: { properties: { type: { const: string } } }[] }> }).$defs;
    const server = defs.serverMessage!.oneOf.map((b) => b.properties.type.const);
    const client = defs.clientMessage!.oneOf.map((b) => b.properties.type.const);
    expect(server.sort()).toEqual([...SERVER_EVENT_TYPES].sort());
    expect(client.sort()).toEqual([...CLIENT_EVENT_TYPES].sort());
  });

  it('모든 type 이 valid fixtures 에 하나 이상 있다', () => {
    const seen = new Set(valid.map((c) => (c.message as { type: string }).type));
    for (const t of [...SERVER_EVENT_TYPES, ...CLIENT_EVENT_TYPES]) expect(seen.has(t), t).toBe(true);
  });
});
