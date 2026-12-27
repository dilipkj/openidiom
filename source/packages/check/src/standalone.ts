/** The check as one file: `node openidiom-check.mjs <address>`, with nothing to install. See scripts/build-check.mjs. */
import { main } from './cli';

process.exitCode = await main(process.argv.slice(2));
