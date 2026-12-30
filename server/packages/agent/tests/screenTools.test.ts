import { describe, expect, it } from 'vitest';
import { asSchema } from 'ai';
import { appScreenToolSet, OPEN_SCREEN, openableScreens } from '../src/screenTools.js';

const targets = (feedback: boolean): unknown => (asSchema(appScreenToolSet({ feedback })[OPEN_SCREEN]!.inputSchema).jsonSchema as { properties: { target: { enum: unknown } } }).properties.target.enum;

describe('open_screen 의 화면', () => {
  it('만든 화면만 주고, 의견 받는 주소가 없으면 의견 보내기를 뺀다', () => {
    expect(targets(true)).toEqual(openableScreens({ feedback: true }));
    expect(targets(true)).toContain('feedback');
    expect(targets(false)).not.toContain('feedback');
    expect(targets(true)).toContain('search');
    expect(targets(true)).toContain('report');
    expect(targets(true)).toContain('history');
  });

  it('되묻지 않고 바로 단추를 올리라고 안내한다', () => {
    const { description } = appScreenToolSet({ feedback: true })[OPEN_SCREEN]!;
    expect(description).toContain('되묻지 말고 바로 부른다');
    expect(appScreenToolSet({ feedback: true, ios: true })[OPEN_SCREEN]!.description).toContain('「화면 어둡게 해 줘」는 display');
    // 안드로이드 앱에는 그 설정이 없다.
    expect(description).toContain('휴대폰 설정에서 바꾼다고 말한다');
  });

  it('번호 인증이 꺼진 서버는 전화번호·주소록 화면을 주지 않는다', () => {
    expect(openableScreens({ feedback: true })).not.toEqual(expect.arrayContaining(['phone']));
    expect(openableScreens({ feedback: true })).not.toContain('phonebook');
    expect(openableScreens({ feedback: true, identity: true })).toEqual(expect.arrayContaining(['phone', 'phonebook']));
  });
});
