import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ResultFiles } from '@pickle/core/task/artifacts.js';
import { FIELDS, freshState, restore, snapshot, type SavedKey, type State } from '../../src/run/loop/state.js';
import type { ResumeState } from '@pickle/core/task/permission.js';

const fixtures = JSON.parse(readFileSync(new URL('../fixtures/tasksResume.json', import.meta.url), 'utf8')) as Record<string, ResumeState>;

const files = new ResultFiles();
files.restore([{ path: '/workspace/a.md', content: 'a' }]);

/** 저장하는 값마다 처음 값과 다른 값 하나. `saved` 를 더하면 여기서 타입 검사가 걸린다. */
const SAMPLES: { [K in SavedKey]: State[K] } = {
  messages: [{ role: 'user', content: '안녕' }],
  seq: 3,
  files,
  fileWriteTried: true,
  fileWritten: true,
  lastToolOk: false,
  acted: true,
  touchedAfterAnswer: true,
  everTouched: true,
  permitted: true,
  refusedIdle: true,
  mustAsk: true,
  limitRefused: true,
  stepBase: 2,
  modelCalls: 4,
  askBase: 1,
  changedAt: new Date('2026-01-02T03:04:05.000Z'),
  askedHosts: { p1: 'shop.test' },
};

describe('작업 루프 상태 선언', () => {
  it('`tasks.resume` 에 남기지 않는 값은 여기 적은 것뿐이다', () => {
    const unsaved = Object.entries(FIELDS).flatMap(([key, field]) => ('keep' in field ? [] : [key]));
    // 새 값을 `job` 으로 선언했다면, 대기를 건너 살아야 하는지 따져 본 뒤 여기에 더한다.
    expect(unsaved.sort()).toEqual(
      ['pending', 'truncated', 'carried', 'pcResume', 'declined', 'gaveUp', 'noResult', 'changed', 'freeAnswer', 'blockedActions', 'blockedPresses', 'payVerdicts', 'computerDenied', 'takeoverMissed', 'answer', 'startedAt', 'pageUrl', 'lastHost', 'reminded', 'repeated', 'cutOff'].sort(),
    );
  });

  it('저장하는 값은 모두 저장한 뒤 그대로 되살아난다', () => {
    const before = Object.assign(freshState(), SAMPLES);
    const after = freshState();
    restore(after, JSON.parse(JSON.stringify(snapshot(before, { peer: true, others: [] }))) as ResumeState, () => true);
    for (const key of Object.keys(SAMPLES) as SavedKey[]) {
      expect(SAMPLES[key], key).not.toEqual(freshState()[key]);
      expect(after[key], key).toEqual(SAMPLES[key]);
    }
  });

  it.each(Object.entries(fixtures))('이전 루프가 남긴 `tasks.resume`(%s)를 읽고 같은 모양으로 다시 쓴다', (_, fixture) => {
    const s = freshState();
    restore(s, fixture, () => true);
    const again = snapshot(s, { peer: fixture.state.flags.askedHosts !== undefined, others: fixture.results ?? [], vaultMark: fixture.state.vaultMark, pc: fixture.pc });
    expect(JSON.parse(JSON.stringify(again))).toEqual(fixture);
  });
});
