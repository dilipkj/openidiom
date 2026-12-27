/**
 * Tells a link that opens a page from a link that does something: hands over a file or calls an API.
 * Following one of those is an action, so it is offered as a control that
 * waits for a say-so and never as a page.
 *
 * It goes by the address and the markup alone, because asking the server would already be the
 * action. A download behind an address that looks like a page is not recognised: mark that link
 * with the `download` attribute, or with data-openidiom-link="action". A link that signs out stays a
 * page, because the policy's navigation.needs_say_so already stops it by name.
 */

export type LinkAction = 'file' | 'action';

const FILE_TYPES = 'csv|tsv|xlsx?|ods|docx?|odt|pptx?|odp|pdf|rtf|zip|gz|tgz|tar|7z|rar|ics|vcf|dmg|exe|msi|pkg|apk|mp3|mp4|mov|wav';
const FILE_NAME = new RegExp(`\\.(?:${FILE_TYPES})$`, 'i');
// Sites show .json and .xml files on ordinary pages, so those two count only when asked for as a format.
const FILE_TYPE = new RegExp(`^(?:${FILE_TYPES}|json|xml)$`, 'i');
const FORMAT_KEYS = new Set(['format', 'export', 'download', 'output']);

/** What following the link does, or null when it opens a page. data-openidiom-link="page" or "action" on the link settles it. */
export function linkAction(el: Element, base?: string): LinkAction | null {
  const marked = (el.getAttribute('data-openidiom-link') ?? '').trim().toLowerCase();
  if (marked === 'page') return null;
  if (marked === 'action') return 'action';
  if (el.hasAttribute('download')) return 'file';
  let u: URL;
  try {
    u = new URL(el.getAttribute('href') ?? '', base ?? el.ownerDocument.baseURI);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const parts = u.pathname.split('/').filter(Boolean);
  const last = parts.at(-1) ?? '';
  if (FILE_NAME.test(last) || /^export$/i.test(last)) return 'file';
  // "/files/8/download" hands over file 8. "/en/download" is usually a page about downloads.
  if (/^download$/i.test(last) && /\d/.test(parts.at(-2) ?? '')) return 'file';
  for (const [key, value] of u.searchParams) {
    if (FORMAT_KEYS.has(key.toLowerCase()) && (FILE_TYPE.test(value) || /^(?:1|true)$/i.test(value))) return 'file';
  }
  // An API address answers a program, so it is not a page of the app. Documentation often lives
  // under "/api/" too, or has "API" further down its address, and those stay pages.
  return parts.length > 1 && /^api$/i.test(parts[0]) && !/\.html?$/i.test(last) ? 'action' : null;
}
