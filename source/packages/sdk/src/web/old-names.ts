const moved = new Set<Storage>();

/**
 * What a browser kept under the old name, Sayso, is copied to the new one the first time a page opens:
 * saved views, settings and the trail. Nothing that is already there is written over.
 */
export function adoptOldNames(storage?: Storage): void {
  try {
    const at = storage ?? window.localStorage;
    if (moved.has(at)) return;
    moved.add(at);
    for (const key of Array.from({ length: at.length }, (_, i) => at.key(i))) {
      if (!key || !/(^|[-_.:])sayso/.test(key)) continue;
      const next = key.replace(/sayso/g, 'openidiom');
      if (at.getItem(next) === null) at.setItem(next, at.getItem(key) ?? '');
    }
  } catch {
    // Storage is off or full. The person starts fresh, as on a first visit.
  }
}
