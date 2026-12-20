import { LANGS, RUBRIC_KEYS, type Lang } from '@daily-brief/schema';
import { countryOf } from '../lib/country';
import { hostOf } from '../lib/url';
import { lookupDomain, outletOf, type Whitelist } from '../lib/whitelist';
import { makeArticle, plainText, toIso, windowVerdict } from './article';
import { Breaker, recordFailure } from './breaker';
import { jaccard, normalizeTitle, SIMILARITY_THRESHOLD, trigrams } from './dedupe';
import { exaSearch } from './exa';
import { fetchFeed } from './rss';
import { mapLimit } from './limit';
import { emptyRun, type Candidate, type SourceContext, type SourceRun } from './types';
import type { CollectConfig } from './config';
import type { Rubriques } from './rubriques';

export const GOOGLE_NEWS_RSS = 'https://news.google.com/rss';

/** Pays des médias acceptés par édition (R2) : un titre d'un autre pays n'est pas recherché. */
const PERIMETER: Record<Lang, readonly string[]> = { fr: ['FR', 'INT'], en: ['US', 'GB', 'INT'], es: ['ES'] };

export type GoogleNewsFeed = { lang: Lang; label: string; url: string };

/** Un titre de Google News : l'article lui-même reste derrière un lien opaque (news.google.com/rss/articles/…). */
export type GoogleNewsItem = { lang: Lang; title: string; publisher: string; publisherUrl: string; publishedAt: string | null; feed: string };

export type GoogleNewsStats = {
  /** Titres distincts lus dans la fenêtre. */
  items: number;
  /** Titres déjà collectés par une autre source (même média, titre voisin). */
  matched: number;
  /** Titres d'un média absent de la liste blanche (jamais recherchés). */
  unknownPublisher: number;
  /** Titres d'un média hors du périmètre de l'édition (R2). */
  outOfPerimeter: number;
  /** Recherches Exa envoyées chez l'éditeur, et articles retrouvés. */
  lookups: number;
  resolved: number;
  /** Titres retenus pour une recherche, laissés de côté (plafond atteint, Exa sans clé ou coupé). */
  notLookedUp: number;
  /** Raison de l'arrêt des recherches Exa, le cas échéant. */
  lookupsStoppedBy: string | null;
};

/** Paramètres d'édition : `hl`, `gl`, `ceid`. */
const editionParams = (e: CollectConfig['googlenews']['editions']['fr'][number]) => new URLSearchParams({ hl: e.hl, gl: e.gl, ceid: e.ceid });

/** Opérateur de fraîcheur de la recherche Google News (`when:1d` pour 24 h). */
export const whenOf = (hours: number): string => (hours <= 24 ? 'when:1d' : `when:${Math.ceil(hours / 24)}d`);

/** Recherche d'une rubrique : ses mots-clés en OU (expressions entre guillemets) et la fraîcheur. */
export function googleNewsQuery(keywords: string[], hours: number): string {
  return `${keywords.map((k) => (/\s/.test(k) ? `"${k.replace(/"/g, '')}"` : k)).join(' OR ')} ${whenOf(hours)}`;
}

/**
 * Flux lus, langue et édition en alternance (FR, EN-US, EN-GB, ES, puis la rubrique suivante) : le plafond
 * `maxRequests` coupe la fin de toutes les éditions plutôt qu'une édition entière. Par édition : la une, puis une
 * rubrique par flux de rubrique Google News (`topics`) ou par recherche sur ses mots-clés (rubriques.json).
 */
export function googleNewsFeeds(cfg: CollectConfig['googlenews'], rubriques: Rubriques, hours: number): GoogleNewsFeed[] {
  const lists: GoogleNewsFeed[][] = [];
  for (const lang of LANGS) {
    for (const edition of cfg.editions[lang]) {
      const params = editionParams(edition);
      const tag = `${lang}-${edition.gl}`;
      const list: GoogleNewsFeed[] = [{ lang, label: `${tag} une`, url: `${GOOGLE_NEWS_RSS}?${params}` }];
      for (const key of RUBRIC_KEYS) {
        const topic = cfg.topics[key];
        const url = topic
          ? `${GOOGLE_NEWS_RSS}/headlines/section/topic/${topic}?${params}`
          : `${GOOGLE_NEWS_RSS}/search?${new URLSearchParams({ q: googleNewsQuery(rubriques[key].keywords[lang], hours) })}&${params}`;
        list.push({ lang, label: `${tag} ${key}`, url });
      }
      lists.push(list);
    }
  }
  const out: GoogleNewsFeed[] = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i]);
  return out;
}

/** Titre sans le nom du média que Google News ajoute à la fin (« Titre - RFI »). */
export function stripPublisher(title: string, publisher: string): string {
  const t = plainText(title);
  const suffix = ` - ${plainText(publisher)}`;
  return publisher && t.endsWith(suffix) && t.length > suffix.length ? t.slice(0, -suffix.length).trim() : t;
}

/**
 * Lit les flux Google News (`concurrency` à la fois, `maxRequests` au plus ; la redirection d'un flux de rubrique
 * est suivie). Garde les titres datés de la fenêtre avec un éditeur (`<source url>`), `maxItemsPerFeed` par flux,
 * sans doublon (même langue, même média, même titre). Aucun article n'est créé ici : voir `resolveGoogleNews`.
 */
export async function collectGoogleNewsItems(ctx: SourceContext): Promise<{ run: SourceRun; items: GoogleNewsItem[] }> {
  const cfg = ctx.config.googlenews;
  const run = emptyRun();
  const breaker = new Breaker();
  const since = ctx.windowStart.toISOString();
  const feeds = googleNewsFeeds(cfg, ctx.rubriques, ctx.config.windowHours).slice(0, cfg.maxRequests);
  const perFeed = await mapLimit(feeds, cfg.concurrency, async (feed): Promise<GoogleNewsItem[]> => {
    if (breaker.open) return [];
    run.requests++;
    try {
      const parsed = await fetchFeed(feed.url, { fetch: ctx.fetch, timeoutMs: cfg.timeoutMs, maxBytes: cfg.maxBytes });
      breaker.success();
      const items: GoogleNewsItem[] = [];
      for (const it of parsed) {
        if (items.length >= cfg.maxItemsPerFeed) break;
        if (!it.source) continue;
        const publishedAt = toIso(it.published);
        const verdict = windowVerdict(publishedAt, since);
        if (verdict === 'old') continue;
        if (verdict === 'undated') {
          run.undated++;
          continue;
        }
        const title = stripPublisher(it.title, it.source.name);
        if (!title) continue;
        items.push({ lang: feed.lang, title, publisher: plainText(it.source.name) || hostOf(it.source.url), publisherUrl: it.source.url, publishedAt, feed: feed.label });
      }
      return items;
    } catch (e) {
      recordFailure(run, breaker, `googlenews ${feed.label}`, e);
      return [];
    }
  });
  const seen = new Set<string>();
  const items: GoogleNewsItem[] = [];
  for (const it of perFeed.flat()) {
    const key = `${it.lang}|${outletOf(ctx.whitelist, it.publisherUrl).key}|${normalizeTitle(it.title)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(it);
  }
  return { run, items };
}

type PoolEntry = { outlet: string; grams: Set<string> };

/** Pool par langue : média et trigrammes du titre de chaque candidat déjà collecté. */
function poolByLang(pool: Candidate[], wl: Whitelist): Record<Lang, PoolEntry[]> {
  const out: Record<Lang, PoolEntry[]> = { fr: [], en: [], es: [] };
  for (const c of pool) {
    const lang = c.article.lang as Lang;
    if (lang in out) out[lang].push({ outlet: outletOf(wl, c.article.url).key, grams: trigrams(c.article.title) });
  }
  return out;
}

type Lookup = { item: GoogleNewsItem; domain: string; outlet: string; full: boolean; grams: Set<string> };

/**
 * Titres à rechercher chez l'éditeur : média de la liste blanche (hors Google News), du périmètre de l'édition
 * (R2), pas déjà collecté. Un seul titre par média et par langue ; d'abord les médias absents du pool de la langue
 * (diversité, R3), puis les médias `full` (le texte sera lisible), puis l'ordre de Google News ; langues en alternance.
 */
export function selectLookups(ctx: SourceContext, items: GoogleNewsItem[], pool: Candidate[]): { lookups: Lookup[]; stats: Pick<GoogleNewsStats, 'matched' | 'unknownPublisher' | 'outOfPerimeter'> } {
  const wl = ctx.whitelist;
  const byLang = poolByLang(pool, wl);
  const represented = Object.fromEntries(LANGS.map((l) => [l, new Set(byLang[l].map((p) => p.outlet))])) as Record<Lang, Set<string>>;
  const stats = { matched: 0, unknownPublisher: 0, outOfPerimeter: 0 };
  const perLang: Record<Lang, (Lookup & { rank: number })[]> = { fr: [], en: [], es: [] };
  items.forEach((item, rank) => {
    const grams = trigrams(item.title);
    const outlet = outletOf(wl, item.publisherUrl).key;
    if (byLang[item.lang].some((p) => p.outlet === outlet && jaccard(p.grams, grams) >= SIMILARITY_THRESHOLD)) {
      stats.matched++;
      return;
    }
    const entry = lookupDomain(wl, item.publisherUrl);
    if (!entry || entry.domain === 'news.google.com') {
      stats.unknownPublisher++;
      return;
    }
    if (!PERIMETER[item.lang].includes(countryOf(item.publisherUrl, wl) ?? '')) {
      stats.outOfPerimeter++;
      return;
    }
    perLang[item.lang].push({ item, domain: entry.domain, outlet, full: entry.status === 'full', grams, rank });
  });
  const ordered = LANGS.map((lang) => {
    const once = new Set<string>();
    return perLang[lang]
      .sort((a, b) => +represented[lang].has(a.outlet) - +represented[lang].has(b.outlet) || +b.full - +a.full || a.rank - b.rank)
      .filter((l) => !once.has(l.outlet) && once.add(l.outlet));
  });
  const lookups: Lookup[] = [];
  for (let i = 0; ordered.some((l) => i < l.length); i++) for (const l of ordered) if (i < l.length) lookups.push(l[i]);
  return { lookups, stats };
}

/**
 * Rend utilisables les titres de Google News, dont les liens sont opaques : un titre déjà collecté par une autre
 * source (même média, titre voisin) est compté et laissé ; un autre est recherché chez son éditeur par Exa
 * (`includeDomains` : le domaine de la liste blanche), `lookups.max` recherches au plus, 2 à la fois. Le résultat
 * n'est gardé que s'il est sur le même média avec un titre voisin (`minSimilarity`). **R1** : le texte n'est demandé
 * à Exa que pour un domaine `full` (`exaSearch`), et `makeArticle` l'écarte pour tout autre. Sans clé Exa : rien
 * n'est recherché. Les articles retrouvés sont ajoutés aux candidats de `run` (origine `googlenews`).
 */
export async function resolveGoogleNews(
  ctx: SourceContext,
  items: GoogleNewsItem[],
  pool: Candidate[],
  exaKey: string | undefined,
  run: SourceRun,
): Promise<GoogleNewsStats> {
  const cfg = ctx.config.googlenews.lookups;
  const { lookups, stats: sel } = selectLookups(ctx, items, pool);
  const stats: GoogleNewsStats = { items: items.length, ...sel, lookups: 0, resolved: 0, notLookedUp: 0, lookupsStoppedBy: null };
  const planned = exaKey ? lookups.slice(0, cfg.max) : [];
  stats.notLookedUp = lookups.length - planned.length;
  if (!exaKey) return stats;
  const breaker = new Breaker();
  const errors = emptyRun();
  const since = ctx.windowStart.toISOString();
  const found = await mapLimit(planned, 2, async (l): Promise<Candidate | null> => {
    if (breaker.open) {
      stats.notLookedUp++;
      return null;
    }
    stats.lookups++;
    try {
      const { results, textRequested } = await exaSearch(
        { query: l.item.title, startPublishedDate: ctx.windowStart, numResults: cfg.numResults, includeDomains: [l.domain] },
        { apiKey: exaKey, fetch: ctx.fetch, timeoutMs: ctx.config.exa.timeoutMs, whitelist: ctx.whitelist },
      );
      breaker.success();
      const hit = results.find((r) => outletOf(ctx.whitelist, r.url).key === l.outlet && jaccard(trigrams(r.title ?? ''), l.grams) >= cfg.minSimilarity);
      if (!hit) return null;
      const { article, discardedText } = makeArticle(
        { url: hit.url, title: hit.title || l.item.title, outlet: l.item.publisher, lang: l.item.lang, publishedAt: hit.publishedDate ?? l.item.publishedAt, origin: 'googlenews', text: textRequested ? hit.text : null },
        ctx.whitelist,
      );
      if (discardedText || (!textRequested && hit.text)) run.discardedTexts++;
      if (!article || windowVerdict(article.publishedAt, since) !== 'ok') return null;
      return { article };
    } catch (e) {
      recordFailure(errors, breaker, `googlenews exa ${l.item.lang} ${l.domain}`, e);
      return null;
    }
  });
  for (const c of found) {
    if (!c) continue;
    stats.resolved++;
    run.candidates.push(c);
  }
  run.errors.push(...errors.errors);
  stats.lookupsStoppedBy = errors.stoppedBy;
  return stats;
}
