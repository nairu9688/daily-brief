import type { Quote } from '@daily-brief/schema';
import { normalizeForMatch, wordsForMatch } from './normalize';

import type { CheckResult } from './result';

type Span = { start: number; end: number; inner: string };
type Paragraph = { text: string; spans: Span[] };

const STRAIGHT = /(?<![\p{L}\p{N}])"([^"\n]+)"(?![\p{L}\p{N}])/gu;
const SPAN_PATTERNS = [/«([^«»\n]+)»/g, /“([^“”\n]+)”/g, STRAIGHT, /„([^„“”\n]+)[“”]/g];
const SPEAKER_WINDOW = 160;
/** Particules d'un nom de famille (« de Gaulle », « del Pino », « van der Vaart », « von der Leyen », « al-Assad »). */
export const NAME_PARTICLES = new Set(['le', 'la', 'de', 'du', 'des', 'del', 'della', 'von', 'van', 'der', 'den', 'di', 'da', 'dos', 'das', 'al', 'el', 'bin', 'ibn', 'ben']);
const TOO_SHORT = 'citation trop courte (3 mots et 15 caractères minimum)';

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Passages entre guillemets d'un paragraphe (« », “ ”, " ", „ “) ; jamais à cheval sur une ligne. */
function paragraphSpans(text: string): Span[] {
  const oddStraight = ((text.match(/"/g) ?? []).length % 2) === 1;
  const spans: Span[] = [];
  for (const re of SPAN_PATTERNS) {
    if (oddStraight && re === STRAIGHT) continue;
    for (const m of text.matchAll(re)) spans.push({ start: m.index!, end: m.index! + m[0].length, inner: m[1] });
  }
  return spans;
}

function paragraphs(text: string): Paragraph[] {
  return text.split('\n').map((p) => ({ text: p, spans: paragraphSpans(p) }));
}

/** Passages entre guillemets du texte source, paragraphe par paragraphe. */
export function quotedSpans(text: string): Span[] {
  return paragraphs(text).flatMap((p) => p.spans);
}

/**
 * Nom de l'orateur, sans sa fonction : champ `speaker` écrit « Nom · fonction » (format attendu, PROMPT.md §R5)
 * ou « Nom, fonction » ; les parenthèses sont ignorées. « Vitali Klitschko, maire de Kiev » → « Vitali Klitschko ».
 */
export function speakerName(speaker: string): string {
  const name = speaker.split(/·|,|\s[–—]\s/)[0].replace(/\(.*?\)/g, ' ').replace(/\s+/g, ' ').trim();
  return name || speaker.trim();
}

/** Nom de famille de l'orateur, particules comprises : « Marine Le Pen » → « Le Pen », « J.D. Vance » → « Vance ». */
export function speakerSurname(speaker: string): string {
  const name = speakerName(speaker);
  const words = name.split(/\s+/).filter((w) => w.length >= 2);
  if (words.length === 0) return name;
  let i = words.length - 1;
  while (i > 0 && NAME_PARTICLES.has(words[i - 1].toLowerCase())) i--;
  const surname = words.slice(i).join(' ');
  // Nom trop court (« Un » dans « Kim Jong Un ») : on exige le nom complet.
  return surname.replace(/[^\p{L}]/gu, '').length < 3 ? name : surname;
}

/**
 * Formes acceptées à côté de la citation : le nom de famille, le nom complet et, pour une particule liée par un
 * trait d'union, le nom sans elle s'il garde au moins 4 lettres (« al-Assad » → « Assad »). Jamais une particule
 * détachée (« de Kiev » ne donne pas « Kiev ») : la fonction ou un lieu ne nomme pas l'orateur.
 */
export function speakerCandidates(speaker: string): string[] {
  const surname = speakerSurname(speaker);
  const out = [surname, speakerName(speaker)];
  const m = /^(\p{L}+)-(\p{L}.*)$/u.exec(surname);
  if (m && NAME_PARTICLES.has(m[1].toLowerCase()) && m[2].replace(/[^\p{L}]/gu, '').length >= 4) out.push(m[2]);
  return [...new Set(out.filter((x) => x.trim() !== ''))];
}

/** Limite connue : une autre personne nommée dans les 160 caractères peut passer pour l'orateur (relu côté éditorial).
 * Le nom, mot entier, doit figurer dans le même paragraphe, à 160 caractères au plus de la citation. */
function speakerNear(para: Paragraph, span: Span, names: string[]): boolean {
  const from = Math.max(0, span.start - SPEAKER_WINDOW);
  const to = Math.min(para.text.length, span.end + SPEAKER_WINDOW);
  const near = normalizeForMatch(para.text.slice(from, to));
  return names.some((n) => new RegExp('(?<![\\p{L}\\p{N}])' + escapeRegex(normalizeForMatch(n)) + '(?![\\p{L}\\p{N}])', 'u').test(near));
}

/** R5 : citation mot pour mot, entre guillemets dans la source, orateur nommé à côté. */
export function checkQuote(quote: Pick<Quote, 'text' | 'speaker'>, sourceText: string | undefined): CheckResult {
  if (!sourceText) return { ok: false, reason: 'texte source indisponible' };
  const target = wordsForMatch(quote.text);
  if (target.trim().split(' ').filter(Boolean).length < 3 || normalizeForMatch(quote.text).length < 15) {
    return { ok: false, reason: TOO_SHORT };
  }
  const surname = speakerSurname(quote.speaker);
  const names = speakerCandidates(quote.speaker);
  let inSpan = false;
  for (const para of paragraphs(sourceText)) {
    for (const span of para.spans) {
      if (!wordsForMatch(span.inner).includes(target)) continue;
      inSpan = true;
      if (speakerNear(para, span, names)) return { ok: true };
    }
  }
  if (inSpan) return { ok: false, reason: `orateur « ${surname} » non nommé à côté de la citation` };
  return wordsForMatch(sourceText).includes(target)
    ? { ok: false, reason: 'paraphrase : le passage existe dans la source, mais hors guillemets' }
    : { ok: false, reason: 'citation introuvable mot pour mot dans la source' };
}
