import { expect, it } from 'vitest';
import { adoptOldNames } from '../src/web/old-names';

it('keeps saved views and settings from before the rename, and never writes over newer ones', () => {
  const kept = new Map([['sayso:slates', 'views'], ['sayso-try:install', 'a'], ['openidiom-try:install', 'b'], ['mysaysothing', 'not ours']]);
  const storage = { get length() { return kept.size; }, key: (i: number) => [...kept.keys()][i] ?? null, getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } as unknown as Storage;
  adoptOldNames(storage);
  expect(kept.get('openidiom:slates')).toBe('views');
  expect(kept.get('openidiom-try:install')).toBe('b');
  expect(kept.has('myopenidiomthing')).toBe(false);
});
