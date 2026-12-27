/**
 * The server as a program: `node packages/server/dist/openidiom-server.mjs`. Settings come from the
 * environment and are listed in docs/SERVER.md.
 */
import { ConfigError, startFromEnv } from './start';

startFromEnv().then(
  (started) => {
    const quit = (): void => {
      started.stop().then(
        () => process.exit(0),
        () => process.exit(1),
      );
    };
    process.once('SIGINT', quit);
    process.once('SIGTERM', quit);
  },
  (err: unknown) => {
    console.error(err instanceof ConfigError ? err.message : `The server could not start: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  },
);
