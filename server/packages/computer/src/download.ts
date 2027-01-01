/** 브라우저가 내려받는 파일 하나를 받는다(명세 21 §16.18). 받는 폴더는 브라우저가 도는 곳이다. */
import type { Browser } from 'playwright-core';

export interface Downloaded {
  /** 사이트가 준 이름. */
  name: string;
  url: string;
  /** 브라우저가 도는 곳의 경로. */
  path: string;
}

export class DownloadFailed extends Error {
  constructor(readonly reason: 'not_started' | 'too_large' | 'unfinished') {
    super(reason);
  }
}

export interface DownloadOptions {
  dir: string;
  maxBytes: number;
  /** 시작을 기다리는 한도. */
  startMs: number;
  /** 다 받기를 기다리는 한도. */
  doneMs: number;
}

const within = <T>(ms: number, p: Promise<T>, fail: () => Error): Promise<T> => {
  let timer: NodeJS.Timeout;
  return Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(fail()), ms)))]).finally(() => clearTimeout(timer));
};

/** `start` 가 일으킨 내려받기를 기다린다. 한도를 넘는 것은 받는 도중에 끊는다. 끝나면 내려받기를 다시 막는다. */
export async function download(browser: Browser, o: DownloadOptions, start: () => Promise<unknown>): Promise<Downloaded> {
  const cdp = await browser.newBrowserCDPSession();
  try {
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: o.dir, eventsEnabled: true });
    let guid = '';
    const began = new Promise<{ url: string; name: string }>((resolve) =>
      cdp.on('Browser.downloadWillBegin', (e) => {
        if (guid) return;
        guid = e.guid;
        resolve({ url: e.url, name: e.suggestedFilename });
      }),
    );
    const done = new Promise<void>((resolve, reject) =>
      cdp.on('Browser.downloadProgress', (e) => {
        if (e.guid !== guid) return;
        if (e.totalBytes > o.maxBytes || e.receivedBytes > o.maxBytes) {
          void cdp.send('Browser.cancelDownload', { guid }).catch(() => {});
          reject(new DownloadFailed('too_large'));
        } else if (e.state === 'completed') resolve();
        else if (e.state === 'canceled') reject(new DownloadFailed('unfinished'));
      }),
    );
    done.catch(() => {});
    await start();
    const file = await within(o.startMs, began, () => new DownloadFailed('not_started'));
    await within(o.doneMs, done, () => new DownloadFailed('unfinished'));
    return { ...file, path: `${o.dir}/${guid}` };
  } finally {
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
    await cdp.detach().catch(() => {});
  }
}
