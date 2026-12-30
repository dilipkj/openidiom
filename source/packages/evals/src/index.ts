/** The Open Idiom eval kit. The CLI in bin/openidiom-eval.mjs wraps main(); everything here also works as a library. */
export { runEval, ORACLE, SLOPPY, sharedProvider, policyOf } from './run';
export type { ProviderChoice, RunOptions } from './run';
export { loadAsks } from './asks';
export { loadFixture, parseFixture, SetupError } from './fixture';
export { createFixtureAdapter } from './adapter';
export type { FixtureAdapter, FixtureAdapterOptions } from './adapter';
export { oracleProvider, sloppyProvider, recordProvider, oracleLines, sloppyLines } from './mocks';
export { judgeAsk } from './judge';
export { score, THRESHOLDS, median } from './score';
export { formatText, formatMarkdown, formatJUnit, formatJSON, headline, xmlText } from './report';
export { chooseProvider, howToListModels, PROVIDERS } from './providers';
export { main, parseArgs, HELP } from './cli';
export { inLanguage, saysDone, saysNotFound } from './language';
export type * from './types';
