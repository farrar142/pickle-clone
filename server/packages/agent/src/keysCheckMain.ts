// `docker compose -f compose.self.yaml run --rm worker keys-check`
import { checkKeys, formatKeys } from './keysCheck.js';

const results = await checkKeys();
for (const line of formatKeys(results)) console.log(line);
process.exit(results.some((r) => r.state === 'fail') ? 1 : 0);
