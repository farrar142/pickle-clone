import { threadRunner } from './runner.js';
import { createExtractorServer } from './server.js';

const port = Number(process.env.EXTRACTOR_PORT ?? 8096);
createExtractorServer({ run: threadRunner(60_000), log: (line) => console.log(line) }).listen(port, () => console.log(`[extractor] :${port}`));
