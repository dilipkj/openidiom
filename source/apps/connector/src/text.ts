/** Turns the text Claude passed into blocks to draw. Light Markdown is understood, and no markup ever is. */
export type Block = { kind: 'heading'; level: 1 | 2 | 3; text: string } | { kind: 'paragraph'; text: string } | { kind: 'item'; text: string; mark: string };

/** Takes off the marks around bold, code and links, and leaves the words as they are. */
export function plainText(s: string): string {
  return s
    .replace(/\[([^\]\n]+)\]\((?:https?:|mailto:)[^)\s]+\)/g, '$1')
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function blocksOf(text: string): Block[] {
  const out: Block[] = [];
  let lines: string[] = [];
  const flush = (): void => {
    const joined = plainText(lines.join(' '));
    lines = [];
    if (joined) out.push({ kind: 'paragraph', text: joined });
  };
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    const item = /^([-*\u2022]|\d{1,3}[.)])\s+(.+)$/.exec(line);
    if (!line || /^([-*_])(\s*\1){2,}$/.test(line)) flush();
    else if (heading) {
      flush();
      out.push({ kind: 'heading', level: Math.min(3, heading[1]!.length) as 1 | 2 | 3, text: plainText(heading[2]!) });
    } else if (item) {
      flush();
      out.push({ kind: 'item', text: plainText(item[2]!), mark: /^\d/.test(item[1]!) ? item[1]!.replace(')', '.') : '' });
    } else if (/^\|.*\|$/.test(line)) {
      // A table row stays one line, so a figure keeps its label beside it.
      flush();
      const cells = line.slice(1, -1).split('|').map(plainText);
      if (!cells.every((c) => /^:?-{2,}:?$/.test(c) || !c)) out.push({ kind: 'paragraph', text: cells.filter(Boolean).join(' \u00B7 ') });
    } else lines.push(line);
  }
  flush();
  return out;
}
