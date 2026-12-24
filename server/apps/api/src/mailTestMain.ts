import { runMailTest } from './mail/mailTest.js';

process.exit(await runMailTest(process.argv.slice(2), process.env, (line) => console.log(line)));
