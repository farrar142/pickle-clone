// 확장과 PC 프로그램은 따로 갱신된다(웹 스토어). 판이 같을 필요는 없고 아래 판 이상이면 된다.

/** 이 PC 프로그램의 내 탭 도구가 요구하는 가장 낮은 확장. 확장의 말이 바뀌면 올린다. */
export const MIN_EXTENSION_VERSION = '0.2.1';

export function extensionOutdated(version: string, minimum = MIN_EXTENSION_VERSION): boolean {
  return version.localeCompare(minimum, 'en', { numeric: true }) < 0;
}
