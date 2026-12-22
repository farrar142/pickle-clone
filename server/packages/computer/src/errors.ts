export class BrowserToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrowserToolError';
  }
}

/** 페이지에 묻는 호출이 한도 안에 두 번 다 돌아오지 않았다. 가리지 못한 글은 내보내지 않는다. `at` 은 그 호출(값·주소 없는 고정 이름). */
export class PageStalledError extends Error {
  constructor(readonly at: string) {
    super(`페이지에 묻는 호출이 돌아오지 않는다(${at})`);
    this.name = 'PageStalledError';
  }
}
