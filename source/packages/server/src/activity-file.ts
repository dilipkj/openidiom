/** Keeps the activity log in one file, a line for each entry. Not exported from index.ts, because it needs Node. */
import { appendFile, chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { ActivityRow, ActivityStore } from './activity';

export function activityFile(file: string): ActivityStore {
  const text = (rows: ActivityRow[]): string => rows.map((r) => `${JSON.stringify(r)}\n`).join('');
  return {
    async load() {
      await mkdir(dirname(file), { recursive: true });
      const kept = await readFile(file, 'utf8').catch((err: { code?: string }) => {
        if (err.code === 'ENOENT') return '';
        throw err;
      });
      if (kept) await chmod(file, 0o600).catch(() => undefined);
      // A line cut short, by a disk that filled up or a server that was stopped, is left out.
      const rows = kept.split('\n').flatMap((line): ActivityRow[] => {
        try {
          const r = JSON.parse(line) as ActivityRow;
          return typeof r?.at === 'string' && typeof r.visit === 'string' && typeof r.ask === 'string' && typeof r.seq === 'number' && typeof r.type === 'string' && typeof r.data === 'object' && r.data ? [r] : [];
        } catch {
          return [];
        }
      });
      if (kept && !kept.endsWith('\n')) await appendFile(file, '\n');
      return rows;
    },
    append: (rows) => appendFile(file, text(rows), { mode: 0o600 }),
    async replace(all) {
      await writeFile(`${file}.new`, text(all), { mode: 0o600 });
      await rename(`${file}.new`, file);
    },
  };
}
