import { describe, expect, it } from 'vitest';
import { agentCallTimeout, staleCall } from '../src/calls.js';

const at = (ms: number) => new Date(ms);

describe('통화 시한', () => {
  it('에이전트: 40초 안에 못 들어오면 not_joined(전화에는 걸지 않는다), 15초 끊기면 lost', () => {
    const starting = { kind: 'user' as const, status: 'starting' as const, createdAt: 0, disconnectedAt: null };
    expect(agentCallTimeout(starting, 39_999)).toBeNull();
    expect(agentCallTimeout(starting, 40_000)).toBe('not_joined');
    expect(agentCallTimeout({ ...starting, kind: 'phone' }, 40_000)).toBeNull();
    const active = { ...starting, status: 'active' as const, disconnectedAt: 100_000 };
    expect(agentCallTimeout(active, 114_999)).toBeNull();
    expect(agentCallTimeout(active, 115_000)).toBe('lost');
    expect(agentCallTimeout({ ...active, disconnectedAt: null }, 999_000)).toBeNull();
    expect(agentCallTimeout({ ...active, status: 'ended' }, 999_000)).toBeNull();
  });

  it('청소: user 60초·phone 90초 넘은 starting, heartbeat 30초 넘게 멈춘 active', () => {
    const c = { kind: 'user' as const, status: 'starting' as const, createdAt: at(0), heartbeatAt: null };
    expect(staleCall(c, 60_000)).toBeNull();
    expect(staleCall(c, 60_001)).toBe('not_joined');
    expect(staleCall({ ...c, kind: 'phone' }, 90_000)).toBeNull();
    expect(staleCall({ ...c, kind: 'phone' }, 90_001)).toBe('not_joined');
    const active = { ...c, status: 'active' as const, heartbeatAt: at(100_000) };
    expect(staleCall(active, 130_000)).toBeNull();
    expect(staleCall(active, 130_001)).toBe('agent_lost');
    expect(staleCall({ ...active, status: 'ended' }, 999_000)).toBeNull();
  });
});
