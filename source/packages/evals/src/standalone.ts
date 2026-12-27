/** The kit as one file for the skill: `node openidiom-eval.mjs`, with nothing to install. See scripts/build-evals.mjs. */
import { fileURLToPath } from 'node:url';
import { main } from './cli';

const code = await main(process.argv.slice(2), { defaultAsks: fileURLToPath(new URL('./evals/northbeam.asks.json', import.meta.url)) });
process.exitCode = code;
// A keep-alive socket to a model vendor must not hold the process open once the report is out.
setTimeout(() => process.exit(code), 500).unref();
