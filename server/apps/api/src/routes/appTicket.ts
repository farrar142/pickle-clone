import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import type { AppPlatform } from '@pickle/protocol';
import { appHref, browserPlatform } from '../appLinks.js';

export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const ERROR_TEXT: Record<string, string> = {
  access_denied: '로그인이 취소됐어요.',
  state_expired: '로그인 시간이 지났어요. 앱에서 다시 시도해 주세요.',
  invite_required: '초대 코드가 필요해요.',
  server_error: '로그인 중 문제가 생겼어요.',
};

/** 앱으로 넘길 버튼이 없는 페이지의 말. */
export const noAppLink = (platform: AppPlatform | null): string => (platform ? '피클 앱에서 다시 시도해 주세요.' : '앱이 있는 휴대폰에서 열어 주세요.');

/** 「앱에서 열기」 페이지. `href` 가 null 이면 버튼이 없다. `extra` 는 버튼 아래에 붙는 이미 안전한 HTML 이다. */
export function openAppPage(href: string | null, message = '', extra = ''): string {
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>피클</title>
<style>body{font-family:"Apple SD Gothic Neo","Hiragino Sans",system-ui,sans-serif;background:#FBF9F4;color:#1B1C19;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;margin:0;gap:16px;padding:24px;text-align:center}a.open{background:#1E6B45;color:#fff;border-radius:12px;padding:14px 28px;text-decoration:none;font-size:18px}a{color:#1E6B45}code{font-size:22px;letter-spacing:2px}</style></head>
<body>${message ? `<p>${escapeHtml(message)}</p>` : ''}${href === null ? '' : `<a class="open" href="${escapeHtml(href)}">앱에서 열기</a>`}${extra}</body></html>`;
}

export function registerAppTicketRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { config } = ctx;

  // App Link 가 앱을 못 잡았을 때 브라우저에 뜨는 페이지. 티켓은 쓰지 않고 앱으로 넘기기만 한다.
  app.get('/app/ticket', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const params = new URLSearchParams();
    if (q.t) params.set('t', q.t.slice(0, 200));
    if (q.error) params.set('error', q.error.slice(0, 50));
    const platform = browserPlatform(req);
    const href = appHref(config, platform, '/app/ticket', params);
    const message = q.error ? (ERROR_TEXT[q.error] ?? ERROR_TEXT.server_error!) : href ? '' : noAppLink(platform);
    return reply
      .header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
      .type('text/html; charset=utf-8')
      .send(openAppPage(href, message));
  });

  // Universal Link 와 https 콜백(webcredentials). Apple 이 리다이렉트 없이 읽는다.
  app.get('/.well-known/apple-app-site-association', async (_req, reply) => {
    if (!config.iosAppId) return reply.status(404).send();
    return reply.header('cache-control', 'public, max-age=300').send({
      applinks: { details: [{ appIDs: [config.iosAppId], components: ['/app/ticket', '/app/connect', '/add/*', '/join/*', '/u/*'].map((path) => ({ '/': path })) }] },
      webcredentials: { apps: [config.iosAppId] },
    });
  });

  app.get('/.well-known/assetlinks.json', async (_req, reply) =>
    reply.header('cache-control', 'public, max-age=300').send([
      {
        // 패스키를 쓰는 서버는 앱이 이 도메인의 로그인 정보를 쓰게 한다.
        relation: ['delegate_permission/common.handle_all_urls', ...(config.passkey ? ['delegate_permission/common.get_login_creds'] : [])],
        target: { namespace: 'android_app', package_name: config.androidPackage, sha256_cert_fingerprints: config.assetlinksFingerprints },
      },
    ]),
  );
}
