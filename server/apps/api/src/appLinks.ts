import type { FastifyRequest } from 'fastify';
import type { AppPlatform } from '@pickle/protocol';
import type { Config } from './config.js';

/**
 * 브라우저에서 앱으로 넘어가는 주소(명세 13 「서버에 더할 것」).
 * 안드로이드는 `intent://`, 아이폰은 개발용 앱 스킴을 켠 서버만 `<스킴>://<서버 호스트><경로>` 다. 없으면 null 이고,
 * 그때 아이폰은 Universal Link(https 주소 그대로)로만 열린다.
 * `extras` 는 intent 의 추가 값이다(`…;` 로 끝난다). 안드로이드에만 쓴다.
 */
export function appHref(config: Config, platform: AppPlatform, path: string, params?: URLSearchParams, extras = ''): string | null {
  const base = new URL(config.publicBaseUrl);
  const tail = `${base.host}${path}${params ? `?${params}` : ''}`;
  if (platform === 'ios') return config.iosDevAppScheme ? `${config.iosDevAppScheme}://${tail}` : null;
  return `intent://${tail}#Intent;scheme=${base.protocol.replace(':', '')};package=${config.androidPackage};${extras}end`;
}

/** 브라우저에 뜨는 페이지에만 쓴다. 로그인·연결은 앱이 플랫폼을 알려 준다. */
export const browserPlatform = (req: FastifyRequest): AppPlatform => (/iPhone|iPad|iPod/.test(req.headers['user-agent'] ?? '') ? 'ios' : 'android');
