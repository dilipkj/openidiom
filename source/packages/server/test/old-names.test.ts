import { expect, it } from 'vitest';
import { withOldNames } from '../src/old-names';

it('reads settings from before the rename, and prefers the new name', () => {
  const env = withOldNames({ SAYSO_PORT: '1', SAYSO_SHARES: 'true', OPENIDIOM_PORT: '2', PORT: '3' });
  expect(env).toMatchObject({ OPENIDIOM_PORT: '2', OPENIDIOM_SHARES: 'true', PORT: '3' });
});
