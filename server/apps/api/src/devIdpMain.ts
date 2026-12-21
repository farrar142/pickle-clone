import { devIdpOptionsFromEnv, startDevIdp } from './devIdp.js';

const o = devIdpOptionsFromEnv(process.env);
if (!o.ok) throw new Error(o.reason);

const idp = await startDevIdp(o.options);
console.log(`가짜 IdP: ${idp.url}  (api 의 PICKLE_AUTH_ISSUER 와 같아야 한다)`);
