/** Settings from before the rename: SAYSO_PORT still works where OPENIDIOM_PORT is not set. */
export function withOldNames<T extends Record<string, string | undefined>>(env: T): T {
  const out: Record<string, string | undefined> = { ...env };
  for (const [name, value] of Object.entries(env)) {
    if (name.startsWith('SAYSO_')) out[`OPENIDIOM_${name.slice(6)}`] ??= value;
  }
  return out as T;
}
