import { startDevIdp } from './devIdp.js';

if (process.env.NODE_ENV === 'production') throw new Error('개발용 가짜 IdP 는 운영에서 띄우지 않는다');

const port = Number(process.env.DEV_IDP_PORT ?? 8090);
const idp = await startDevIdp({
  clientId: process.env.PICKLE_AUTH_CLIENT_ID ?? 'dev-client',
  clientSecret: process.env.PICKLE_AUTH_CLIENT_SECRET ?? 'dev-secret',
  redirectUri: process.env.PICKLE_AUTH_REDIRECT_URI ?? 'http://127.0.0.1:8080/auth/callback',
  port,
});
console.log(`가짜 IdP: ${idp.url}  (.env 의 PICKLE_AUTH_ISSUER 와 같아야 한다)`);
