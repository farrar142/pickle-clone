import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const page = (title: string, body: string): string => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

const listen = async (server: Server): Promise<number> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
};

/** 두 출처: 본문은 `127.0.0.1`, 다른 출처 프레임은 `localhost`(사이트가 달라 다른 프로세스로 뜬다). */
export async function startSite(): Promise<{ origin: string; stop(): Promise<void> }> {
  const other = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(page('frame', `<button onclick="this.textContent='프레임에서 눌림'">프레임 단추</button><input aria-label="프레임 칸">`));
  });
  const otherPort = await listen(other);
  const main = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    const path = new URL(req.url!, 'http://site').pathname;
    if (path === '/popup') return res.end(page('새 창', `<p>새 창 내용 opener=<span id="o"></span></p><button onclick="window.close()">마치기</button><script>o.textContent = String(!!window.opener)</script>`));
    res.end(
      page(
        '가게',
        `<h1>가게</h1>
<input aria-label="찾는 말" id="q"><button onclick="out.textContent = '찾음: ' + q.value">찾기</button><p id="out"></p>
<a href="/popup" target="_blank">새 탭</a>
<button onclick="window.open('/popup', 'p', 'popup,width=400,height=300')">팝업</button>
<iframe title="결제" src="http://localhost:${otherPort}/frame" width="400" height="120"></iframe>`,
      ),
    );
  });
  const port = await listen(main);
  return {
    origin: `http://127.0.0.1:${port}`,
    async stop() {
      await Promise.all([main, other].map((s) => new Promise((resolve) => (s.closeAllConnections(), s.close(resolve)))));
    },
  };
}
