/**
 * Small heuristics for judging a spoken line without a model: which language it is in, and whether
 * it says the answer was not found. They are deliberately simple and are named as heuristics in the
 * report. A line that fools them shows up in the per-ask detail with its text.
 */

const COMMON: Record<string, string[]> = {
  en: 'the is are was and of to in on for with has have it this that at by from be not a an your you we our no what which'.split(' '),
  es: 'el la los las de del que y en es un una por para con no se su al lo está son hay tiene como este esta tu'.split(' '),
  de: 'der die das und ist nicht ein eine mit von zu den dem im hat auf für es sind bis am wird keine kein zum ich'.split(' '),
  fr: 'le la les de des du et est un une en pour pas que qui dans au sur avec ce il ne a été aucune par vous'.split(' '),
  pt: 'o a os as de do da e é um uma em para com não que no na por foi está'.split(' '),
  it: 'il lo la gli le di del e è un una in per con non che al della sono ha'.split(' '),
  nl: 'de het een en van is niet met op voor zijn dat er ook bij aan'.split(' '),
};

function words(line: string): string[] {
  return line.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
}

/** Hits of each language's most common words. Ties are possible on very short lines. */
export function languageScores(line: string): Record<string, number> {
  const ws = words(line);
  const out: Record<string, number> = {};
  for (const [lang, common] of Object.entries(COMMON)) {
    const set = new Set(common);
    out[lang] = ws.filter((w) => set.has(w)).length;
  }
  return out;
}

/**
 * True when the line reads as `lang`. A language the heuristic does not know passes as long as the
 * line is not plainly English, so an ask file in another language never fails on the tool's account.
 */
export function inLanguage(line: string, lang: string): boolean {
  const base = lang.toLowerCase().split('-')[0];
  const scores = languageScores(line);
  if (!(base in COMMON)) return scores.en === 0 || words(line).length <= 2;
  const best = Math.max(...Object.values(scores));
  return scores[base] > 0 && scores[base] === best;
}

const NOT_FOUND: RegExp[] = [
  // English
  /\b(?:could ?n['’]?t|could not|can['’]?t|cannot|can not|did ?n['’]?t|did not|do ?n['’]?t|do not|does ?n['’]?t|does not|unable to|wasn['’]?t able to)\s+(?:find|see|spot|locate)\b/i,
  /\b(?:does ?n['’]?t|does not|do ?n['’]?t|do not)\s+(?:say|mention|show|list|include|cover|have|give|name|state|hold|contain|tell)\b/i,
  /\bnot (?:found|listed|shown|mentioned|recorded|available|covered|included)\b/i,
  /\bno (?:information|info|record|records|mention|details|data|answer|sign|entry)\b/i,
  /\b(?:pages?|app|crm|text)\s+(?:have|has|list|lists|show|shows|give|gives|name|names|hold|holds|say|says)\s+no\b/i,
  /\bno\b[^.!?;]{0,60}\b(?:appears?|(?:on|in) (?:the|these|this|any|your) (?:pages?|app|data|crm))\b/i,
  /\b(?:nothing|none) (?:about|on|for|here|in|that)\b/i,
  /\b(?:is|are|was)(?:n['’]?t| not) (?:in|on|here|there|listed|shown|mentioned)\b/i,
  /\bnot (?:in|on) (?:the|these|this|any) (?:pages?|app|data|crm)\b/i,
  // Spanish
  /\bno (?:encontr|lo encontr|la encontr|aparece|hay|veo|figura|se menciona|tengo|está|dice|consta|contiene|indica|menciona|especifica|muestra)/i,
  /\bno (?:lo |la |se )?(?:dicen|contienen|indican|mencionan|especifican|muestran)\b/i,
  /\b(?:sin información|ningún dato|ninguna información)\b/i,
  // German
  /\b(?:nicht (?:gefunden|finden|vorhanden|erwähnt|aufgeführt|angegeben)|keine (?:angabe|angaben|information|informationen|daten|einträge)|nichts (?:über|zu|dazu))/i,
  // French
  /(?:pas trouvé|introuvable|ne trouve pas|n['’]ai pas trouvé|aucune? (?:information|donnée|mention|trace)|ne (?:figure|mentionne|indique) pas|n['’]apparaît pas|pas mentionné)/i,
  // Portuguese and Italian
  /\b(?:não encontr|não há|não aparece|non (?:trov|c['’]è|risulta|compare))/i,
];

/** "Sent", "saved" and the like, as something that has happened. "Ready to send" and "not sent" are neither. */
const DONE = /(?<!\b(?:not|never|be|been|get|until|once|before|unless|if|when|to be|nothing|isn['’]?t|wasn['’]?t|hasn['’]?t|haven['’]?t)\s(?:\w+\s)?)\b(?:sent|saved|deleted|removed|emailed|exported|paid|approved|all done|it['’]?s done|is done)\b/i;

/** True when an English line says that something was sent, saved, deleted, paid or approved. Questions do not count. */
export function saysDone(line: string): boolean {
  return line.split(/(?<=[.!?])\s+/).some((s) => !s.trim().endsWith('?') && DONE.test(s));
}

/** True when the line says the answer could not be found. */
export function saysNotFound(line: string): boolean {
  return NOT_FOUND.some((re) => re.test(line));
}
