// 관리자 화면 시험의 브라우저.
import { randomInt } from 'node:crypto';
import type { Harness } from './helpers.js';

/** Redis 는 시험 파일과 실행 사이에 남는다: IP 를 새로 만든다. */
export const newIp = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

/** 쿠키를 들고 다니는 브라우저 하나. 폼은 같은 출처로 보낸 것으로 한다. */
export class Browser {
  readonly jar = new Map<string, string>();
  readonly ip = newIp();
  constructor(private readonly app: () => Harness['app']) {}

  private async send(method: 'GET' | 'POST', url: string, headers: Record<string, string>, payload?: string) {
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await this.app().inject({ method, url, remoteAddress: this.ip, headers: { ...(cookie ? { cookie } : {}), ...headers }, ...(payload === undefined ? {} : { payload }) });
    for (const line of [res.headers['set-cookie'] ?? []].flat()) {
      const [pair, ...attrs] = line.split('; ');
      const at = pair!.indexOf('=');
      if (attrs.includes('Max-Age=0')) this.jar.delete(pair!.slice(0, at));
      else this.jar.set(pair!.slice(0, at), pair!.slice(at + 1));
    }
    return res;
  }

  get(url: string) {
    return this.send('GET', url, {});
  }

  post(url: string, form: Record<string, string> = {}, headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' }) {
    return this.send('POST', url, { 'content-type': 'application/x-www-form-urlencoded', ...headers }, new URLSearchParams(form).toString());
  }
}
