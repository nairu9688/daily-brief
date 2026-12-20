import { z } from 'zod';
import { LANGS, type Lang } from '@daily-brief/schema';
import { makeArticle, windowVerdict } from './article';
import { Breaker, describeError, recordFailure } from './breaker';
import { BodyError, decodeBody, deadline, HttpError, readCapped, USER_AGENT, type HttpFetch } from './http';
import { emptyRun, type SourceContext, type SourceRun } from './types';

export const GDELT_DOC = 'https://api.gdeltproject.org/api/v2/doc/doc';

/** Article de `mode=ArtList` : analyse tolérante (une entrée mal formée est ignorée). */
const ArticleSchema = z.object({
  url: z.string().min(1),
  title: z.string().nullish(),
  seendate: z.string().nullish(),
  domain: z.string().nullish(),
  language: z.string().nullish(),
  sourcecountry: z.string().nullish(),
});
/** Sans résultat, GDELT renvoie `{}`. */
const ResponseSchema = z.object({ articles: z.array(z.unknown()).optional() });

export type GdeltArticle = z.infer<typeof ArticleSchema>;

/** GDELT donne la langue en toutes lettres (« French »). */
const LANG_CODES: Record<string, string> = { french: 'fr', english: 'en', spanish: 'es' };

/** Langue ISO 639-1 d'un article : nom connu converti, langue de la requête si absente, autre langue rendue telle quelle (écartée ensuite). */
export function gdeltLang(language: string | null | undefined, fallback: Lang): string {
  const l = (language ?? '').trim().toLowerCase();
  return l === '' ? fallback : (LANG_CODES[l] ?? l);
}

/** `seendate` (« 20261219T141500Z ») en ISO 8601, ou null. */
export function gdeltDate(seendate: string | null | undefined): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec((seendate ?? '').trim());
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** GDELT espace la ponctuation de ses titres (« l ' enjeu » , « gouvernement , ») : on la recolle. */
export function cleanGdeltTitle(title: string | null | undefined): string {
  return (title ?? '')
    .replace(/\s+'\s+/g, '’')
    .replace(/\s+([,.])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** URL d'une requête ArtList sur les `hours` dernières heures, les plus récents d'abord. */
export function gdeltUrl(query: string, c: { maxRecords: number; hours: number }): string {
  const params = new URLSearchParams({ query, mode: 'ArtList', format: 'json', maxrecords: String(c.maxRecords), timespan: `${c.hours}h`, sort: 'DateDesc' });
  return `${GDELT_DOC}?${params}`;
}

/** Réponse texte de GDELT (requête refusée : mot trop court, syntaxe) : message court, sans retour à la ligne. */
export class GdeltQueryError extends Error {
  constructor(message: string) {
    super(`requête refusée par GDELT : ${message.replace(/\s+/g, ' ').trim().slice(0, 160)}`);
    this.name = 'GdeltQueryError';
  }
}

/** Un appel ArtList, borné en temps et en taille. GDELT répond parfois en texte (avec un statut 200) : GdeltQueryError. */
export async function gdeltSearch(query: string, c: { fetch: HttpFetch; timeoutMs: number; maxBytes: number; maxRecords: number; hours: number; signal?: AbortSignal }): Promise<GdeltArticle[]> {
  const url = gdeltUrl(query, c);
  const res = await c.fetch(url, { signal: deadline(c.timeoutMs, c.signal), headers: { accept: 'application/json', 'user-agent': USER_AGENT } });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new HttpError(res.status, url);
  }
  const text = decodeBody(await readCapped(res, c.maxBytes), res.headers.get('content-type'));
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    if (text.trim() === '') return [];
    throw new GdeltQueryError(text);
  }
  const parsed = ResponseSchema.safeParse(json);
  if (!parsed.success) throw new BodyError('réponse GDELT inattendue');
  return (parsed.data.articles ?? []).slice(0, c.maxRecords).flatMap((a) => {
    const r = ArticleSchema.safeParse(a);
    return r.success ? [r.data] : [];
  });
}

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * GDELT DOC 2.0, sans clé : les requêtes de `gdelt.queries`, langue par langue en alternance, **une à la fois**,
 * espacées d'au moins `minIntervalMs` (GDELT demande 5 s), `maxRequests` au plus. Toute réponse HTTP en erreur
 * (429 surtout : la limite vaut pour l'adresse de sortie, partagée) coupe la source pour le passage ; une requête
 * refusée en texte ne coupe que cette requête. Métadonnées seulement : le texte intégral passe ensuite par
 * fulltext.ts, pour les domaines `full` seulement (R1). Articles hors fenêtre ou sans date ignorés.
 */
export async function collectGdelt(ctx: SourceContext): Promise<SourceRun> {
  const cfg = ctx.config.gdelt;
  const run = emptyRun();
  const breaker = new Breaker();
  const sleep = ctx.sleep ?? sleepFor;
  const since = ctx.windowStart.toISOString();
  const queue: { lang: Lang; query: string; index: number }[] = [];
  for (let i = 0; LANGS.some((l) => i < cfg.queries[l].length); i++) {
    for (const lang of LANGS) if (i < cfg.queries[lang].length) queue.push({ lang, query: cfg.queries[lang][i], index: i + 1 });
  }
  const seen = new Set<string>();
  for (const { lang, query, index } of queue) {
    if (breaker.open || run.requests >= cfg.maxRequests) break;
    if (run.requests > 0) await sleep(cfg.minIntervalMs);
    run.requests++;
    try {
      const articles = await gdeltSearch(query, { fetch: ctx.fetch, timeoutMs: cfg.timeoutMs, maxBytes: cfg.maxBytes, maxRecords: cfg.maxRecords, hours: ctx.config.windowHours });
      for (const a of articles) {
        const publishedAt = gdeltDate(a.seendate);
        const verdict = windowVerdict(publishedAt, since);
        if (verdict === 'old') continue;
        const { article } = makeArticle({ url: a.url, title: cleanGdeltTitle(a.title), outlet: a.domain, lang: gdeltLang(a.language, lang), publishedAt, origin: 'gdelt' }, ctx.whitelist);
        if (!article || article.lang !== lang || seen.has(article.id)) continue;
        seen.add(article.id);
        if (verdict === 'undated') run.undated++;
        else run.candidates.push({ article });
      }
      breaker.success();
    } catch (e) {
      // Toute erreur HTTP de GDELT coupe la source : insister ne ferait qu'allonger la pénalité de l'adresse.
      if (e instanceof HttpError) {
        breaker.reason = run.stoppedBy = `HTTP ${e.status}`;
        run.errors.push(`gdelt ${lang} #${index} : ${describeError(e)} — source coupée`);
        break;
      }
      if (e instanceof GdeltQueryError) {
        run.errors.push(`gdelt ${lang} #${index} : ${e.message}`);
        continue;
      }
      if (recordFailure(run, breaker, `gdelt ${lang} #${index}`, e)) break;
    }
  }
  return run;
}
