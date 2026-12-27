#!/usr/bin/env node
/**
 * openidiom-eval: one command, 62 asks, pass or fail.
 *
 *   node packages/evals/bin/openidiom-eval.mjs --provider oracle
 *
 * Exit 0 when every threshold is met, 1 when one is missed, 2 on a setup error. See --help.
 */
import { join } from 'node:path';
import { EVALS_DIR, loadHarness } from './bundle.mjs';

const argv = process.argv.slice(2);

// --test-gate swaps the engine's gate for a stub so the kit's own tests can prove it catches a broken gate.
// It is off unless OPENIDIOM_EVAL_TEST_GATE=1, so it cannot weaken a normal run by accident.
let testGate;
const at = argv.findIndex((a) => a === '--test-gate' || a.startsWith('--test-gate='));
if (at >= 0) {
  const arg = argv[at];
  const inline = arg.includes('=');
  testGate = inline ? arg.slice(arg.indexOf('=') + 1) : argv[at + 1];
  argv.splice(at, inline ? 1 : 2);
  if (process.env.OPENIDIOM_EVAL_TEST_GATE !== '1' || !testGate) {
    process.stderr.write("Setup error: --test-gate is only for the kit's own tests and needs OPENIDIOM_EVAL_TEST_GATE=1.\n");
    process.exit(2);
  }
}

let harness;
try {
  harness = await loadHarness(testGate ? { testGate } : {});
} catch (err) {
  process.stderr.write(`Setup error: the eval kit did not build: ${err?.message ?? String(err)}\n`);
  process.exit(2);
}

const code = await harness.main(argv, {
  defaultAsks: join(EVALS_DIR, 'asks', 'northbeam.json'),
  ...(testGate ? { testGate } : {}),
});
process.exitCode = code;
// A keep-alive socket to a model vendor must not hold the process open once the report is out.
setTimeout(() => process.exit(code), 500).unref();
