// A small Markdown renderer for the guides in docs/. It covers what those files use: headings,
// paragraphs, fenced code, tables, lists with nested blocks, quotes, and inline code, bold, italic
// and links. Raw HTML in a guide is shown as text, never passed through.

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The id GitHub gives a heading, so links written for GitHub land in the same place here. */
export function slug(text) {
  return text
    .replace(/`/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .replace(/ /g, '-');
}

/** Inline Markdown to HTML. `link(href)` returns the address to use, or null to keep only the words. */
export function inline(text, link = (href) => href) {
  const kept = [];
  const keep = (html) => `\u0000${kept.push(html) - 1}\u0000`;
  let s = text.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, _t, code) => keep(`<code>${esc(code.trim())}</code>`));
  s = esc(s);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, words, href) => {
    const to = link(href.replace(/&amp;/g, '&'));
    return to ? keep(`<a href="${esc(to)}">`) + words + keep('</a>') : words;
  });
  s = s.replace(/\*\*([^*]+(?:\*(?!\*)[^*]*)*)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[Number(i)]);
}

const FENCE = /^(\s*)(```+|~~~+)\s*([\w+-]*)\s*$/;
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const ROW = /^\s*\|.*\|\s*$/;
const RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function cells(line) {
  const out = [];
  let cur = '';
  let code = false;
  const body = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '`') code = !code;
    if (c === '\\' && body[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (c === '|' && !code) {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

/**
 * Markdown to HTML. Returns the HTML, the first heading as the title, and the second-level headings.
 * `link` rewrites addresses, as in `inline`.
 */
export function render(markdown, { link } = {}) {
  const used = new Map();
  const heads = [];
  let title = '';
  const idFor = (text) => {
    const base = slug(text) || 'section';
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
  const plain = (text) => text.replace(/`/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*/g, '').trim();

  function blocks(lines) {
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i++;
        continue;
      }
      const fence = FENCE.exec(line);
      if (fence) {
        const [, indent, ticks, lang] = fence;
        const body = [];
        i++;
        while (i < lines.length && !(lines[i].trim().startsWith(ticks) && lines[i].trim().replace(/[`~]/g, '') === '')) {
          body.push(lines[i].startsWith(indent) ? lines[i].slice(indent.length) : lines[i]);
          i++;
        }
        i++;
        out.push(`<pre${lang ? ` data-lang="${esc(lang)}"` : ''}><code>${esc(body.join('\n'))}</code></pre>`);
        continue;
      }
      const head = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
      if (head) {
        const level = head[1].length;
        const words = plain(head[2]);
        if (level === 1 && !title) {
          title = words;
          out.push(`<h1>${inline(head[2], link)}</h1>`);
        } else {
          const id = idFor(head[2]);
          if (level === 2) heads.push({ id, text: words });
          out.push(`<h${level} id="${esc(id)}"><a class="anchor" href="#${esc(id)}">${inline(head[2], link)}</a></h${level}>`);
        }
        i++;
        continue;
      }
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
        out.push('<hr>');
        i++;
        continue;
      }
      if (ROW.test(line) && i + 1 < lines.length && RULE.test(lines[i + 1])) {
        const headCells = cells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && ROW.test(lines[i])) rows.push(cells(lines[i++]));
        const th = headCells.map((c) => `<th scope="col">${inline(c, link)}</th>`).join(' ');
        const tr = rows.map((r) => `<tr>${headCells.map((_, k) => `<td>${inline(r[k] ?? '', link)}</td>`).join(' ')}</tr>`).join('\n');
        out.push(`<div class="table"><table><thead><tr>${th}</tr></thead><tbody>\n${tr}\n</tbody></table></div>`);
        continue;
      }
      if (/^\s*>/.test(line)) {
        const body = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
        out.push(`<blockquote>${blocks(body)}</blockquote>`);
        continue;
      }
      const item = ITEM.exec(line);
      if (item) {
        const ordered = /\d/.test(item[2]);
        const base = item[1].length;
        const items = [];
        const start = ordered ? Number.parseInt(item[2], 10) : 1;
        while (i < lines.length) {
          const m = ITEM.exec(lines[i]);
          if (!m || m[1].length !== base || /\d/.test(m[2]) !== ordered) break;
          const width = base + m[2].length + 1;
          const body = [m[3]];
          i++;
          while (i < lines.length) {
            const next = lines[i];
            if (!next.trim()) {
              // A blank line stays in the item only when indented text follows it.
              let j = i;
              while (j < lines.length && !lines[j].trim()) j++;
              if (j < lines.length && /^\s+/.test(lines[j]) && lines[j].search(/\S/) > base && !(ITEM.exec(lines[j])?.[1].length === base)) {
                body.push('');
                i++;
                continue;
              }
              break;
            }
            const indent = next.search(/\S/);
            const again = ITEM.exec(next);
            if (again && again[1].length <= base) break;
            if (indent <= base && (/^(#{1,6})\s/.test(next) || FENCE.test(next) || ROW.test(next))) break;
            body.push(indent >= width ? next.slice(width) : next.trim());
            i++;
          }
          let html = blocks(body);
          const one = /^<p>([\s\S]*)<\/p>$/.exec(html);
          if (one && !one[1].includes('<p>')) html = one[1];
          else html = html.replace(/^<p>([\s\S]*?)<\/p>/, '$1');
          items.push(`<li>${html}</li>`);
          while (i < lines.length && !lines[i].trim()) {
            const j = lines.slice(i).findIndex((l) => l.trim());
            const m2 = j < 0 ? null : ITEM.exec(lines[i + j]);
            if (m2 && m2[1].length === base && /\d/.test(m2[2]) === ordered) i += j;
            else break;
          }
        }
        const tag = ordered ? 'ol' : 'ul';
        out.push(`<${tag}${ordered && start !== 1 ? ` start="${start}"` : ''}>\n${items.join('\n')}\n</${tag}>`);
        continue;
      }
      const para = [line.trim()];
      i++;
      while (i < lines.length && lines[i].trim() && !FENCE.test(lines[i]) && !/^#{1,6}\s/.test(lines[i]) && !ITEM.test(lines[i]) && !/^\s*>/.test(lines[i]) && !(ROW.test(lines[i]) && i + 1 < lines.length && RULE.test(lines[i + 1]))) {
        para.push(lines[i].trim());
        i++;
      }
      out.push(`<p>${inline(para.join(' '), link)}</p>`);
    }
    return out.join('\n');
  }

  const html = blocks(markdown.replace(/\r\n?/g, '\n').split('\n'));
  return { html, title, heads };
}
