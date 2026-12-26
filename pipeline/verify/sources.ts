import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RawCollectionSchema } from '@daily-brief/schema';
import { hostOf, tryNormalizeUrl } from '../lib/url';
import { loadWhitelist, lookupDomain, outletOf, type Whitelist } from '../lib/whitelist';
import { parseArticleFile } from '../articles/article-file';
import { loadNewsletters } from '../newsletters/config';

/** Textes lus du jour, indexés par URL : articles en texte intégral (R1) et newsletters. */
export interface SourceTexts {
  textFor(url: string): string | undefined;
  /** Vrai si l'URL est citée dans une newsletter du jour : son texte compte alors comme lu (R1). */
  inNewsletter(url: string): boolean;
  /** Vrai si l'URL est celle d'un article abonné du jour marqué complet (`articles/*.md`, interrupteur à on) : texte lu (R1). */
  inSubscriberArticle(url: string): boolean;
  /** Vrai si l'URL est celle d'une fiche abonnée du jour, complète ou non : R2 (URL stable de portail) et provenance (R1). */
  isSubscriberUrl(url: string): boolean;
  /** Vrai si l'URL est celle d'un article de `raw.json`, avec ou sans texte, après la normalisation de la collecte (R1, provenance). */
  inCollect(url: string): boolean;
  /** URL (telles que collectées) des articles de `raw.json` dont le titre est celui-ci, à la ponctuation, la casse et aux accents près. */
  collectedWithTitle(title: string): string[];
}

/** Titre réduit pour comparaison : sans accents, ponctuation ni casse ; vide s'il est trop court pour identifier un article. */
export function titleKey(title: string): string {
  const k = title
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return k.length >= 12 ? k : '';
}

/** Article abonné relu dans `articles/*.md` : seuls les articles complets comptent comme lus. */
export type SubscriberArticle = { url: string; text: string; complete: boolean };

/** Liens markdown `[texte](url)` : seuls ceux-là comptent (brief:newsletters n'en écrit que depuis des <a> visibles). */
const LINK = /\[[^\]\n]*\]\((https?:\/\/[^\s()<>]+)\)/g;
/** En-tête écrit par brief:newsletters : `---\nnewsletter: <id>\ndomain: <domaine de l'éditeur>\n---`. */
const FRONT_MATTER = /^---\n([\s\S]*?)\n---\n*/;

/** Ce qu'une newsletter peut faire compter comme lu (défense en profondeur, revue du lot 7). */
export type NewsletterScope = {
  /** Domaines de la liste blanche : un lien vers eux compte. */
  whitelist?: Whitelist;
  /** Domaines des éditeurs de newsletters.json : le `domain` de l'en-tête ne compte que s'il en fait partie (sans cette liste, il compte). */
  publisherDomains?: ReadonlySet<string>;
};

function splitFrontMatter(newsletter: string): { domain: string | null; body: string } {
  const m = FRONT_MATTER.exec(newsletter);
  if (!m) return { domain: null, body: newsletter };
  const d = /^domain:\s*([a-z0-9.-]+)\s*$/m.exec(m[1]);
  return { domain: d ? d[1].toLowerCase() : null, body: newsletter.slice(m[0].length) };
}

/** Découpe une newsletter en blocs : lignes vides et titres markdown. */
function blocksOf(newsletter: string): string[] {
  return newsletter.split(/\n\s*\n|\n(?=#)/).filter((b) => b.trim() !== '');
}

/** URL des liens `[texte](url)` d'un bloc, normalisées ; une URL nue ou à parenthèses non encodées est ignorée. */
function urlsIn(block: string): string[] {
  const out: string[] = [];
  for (const m of block.matchAll(LINK)) {
    const u = tryNormalizeUrl(m[1].replace(/&amp;/g, '&'));
    if (u) out.push(u);
  }
  return out;
}

export function buildSourceTexts(
  articles: { url: string; text: string | null; title?: string }[],
  newsletters: string[],
  scope: NewsletterScope = {},
  subscriber: SubscriberArticle[] = [],
): SourceTexts {
  const byUrl = new Map<string, string[]>();
  const add = (url: string | null, text: string) => {
    if (!url) return;
    byUrl.set(url, [...(byUrl.get(url) ?? []), text]);
  };
  const collected = new Set<string>();
  const byTitle = new Map<string, string[]>();
  for (const a of articles) {
    const u = tryNormalizeUrl(a.url);
    if (!u) continue;
    collected.add(u);
    if (a.text) add(u, a.text);
    const k = a.title ? titleKey(a.title) : '';
    if (k) byTitle.set(k, [...(byTitle.get(k) ?? []), a.url]);
  }
  const newsletterUrls = new Set<string>();
  for (const nl of newsletters) {
    // Le texte d'une URL est son bloc et le bloc précédent (le lien suit souvent le paragraphe).
    // Les fragments sont ignorés : une newsletter qui cite a.com/live#p1 fait lire a.com/live.
    // Seuls comptent les liens vers le domaine de l'éditeur (en-tête) ou un domaine de la liste blanche.
    const { domain, body } = splitFrontMatter(nl);
    const publisher = domain && (!scope.publisherDomains || scope.publisherDomains.has(domain)) ? domain : null;
    const inScope = (u: string) => {
      const h = hostOf(u);
      return (publisher !== null && (h === publisher || h.endsWith(`.${publisher}`))) || (scope.whitelist !== undefined && lookupDomain(scope.whitelist, u) !== undefined);
    };
    const seen = new Set<string>();
    const blocks = blocksOf(body);
    blocks.forEach((block, i) => {
      for (const u of urlsIn(block)) {
        if (!inScope(u)) continue;
        newsletterUrls.add(u);
        if (seen.has(u)) continue;
        seen.add(u);
        add(u, i > 0 ? `${blocks[i - 1]}\n\n${block}` : block);
      }
    });
  }
  // Articles abonnés : « Complet: oui » seulement ; « Complet: non » reste « titre + lien ».
  const subscriberUrls = new Set<string>();
  const anySubscriber = new Set<string>();
  for (const a of subscriber) {
    const u = tryNormalizeUrl(a.url);
    if (u) anySubscriber.add(u);
    if (!a.complete || !u) continue;
    subscriberUrls.add(u);
    add(u, a.text);
  }
  return {
    textFor: (url) => {
      const texts = byUrl.get(tryNormalizeUrl(url) ?? '');
      return texts ? texts.join('\n\n') : undefined;
    },
    inNewsletter: (url) => newsletterUrls.has(tryNormalizeUrl(url) ?? ''),
    inSubscriberArticle: (url) => subscriberUrls.has(tryNormalizeUrl(url) ?? ''),
    isSubscriberUrl: (url) => anySubscriber.has(tryNormalizeUrl(url) ?? ''),
    inCollect: (url) => collected.has(tryNormalizeUrl(url) ?? ''),
    collectedWithTitle: (title) => {
      const k = titleKey(title);
      return k ? (byTitle.get(k) ?? []) : [];
    },
  };
}

const WHITELIST_PATH = fileURLToPath(new URL('../config/whitelist.json', import.meta.url));

/** Index écrit par brief:articles à côté des fiches : jamais lu comme une fiche. */
export const ARTICLES_INDEX = 'index.md';

/**
 * Articles abonnés d'un dossier du jour (`articles/*.md`, écrits par brief:articles ; `index.md` exclu). Un fichier
 * dont l'en-tête est illisible, dont l'URL n'est pas https, ou dont l'URL est d'un autre média que sa clé `outlet`
 * (ou dont la présence dans la liste blanche ne correspond pas à `listed`) est ignoré et signalé dans `rejected`.
 * Un média hors liste blanche est accepté : brief:articles ne l'écrit qu'avec l'URL d'origine de l'article, sur son domaine.
 */
export function loadSubscriberArticles(dayDir: string, whitelist: Whitelist): { articles: SubscriberArticle[]; rejected: string[] } {
  const dir = join(dayDir, 'articles');
  const articles: SubscriberArticle[] = [];
  const rejected: string[] = [];
  if (!existsSync(dir)) return { articles, rejected };
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.md') && x !== ARTICLES_INDEX).sort()) {
    const a = parseArticleFile(readFileSync(join(dir, f), 'utf8'));
    const url = a && /^https:\/\//.test(a.url) ? tryNormalizeUrl(a.url) : null;
    const id = url ? outletOf(whitelist, url) : null;
    if (!a || !url || !id || id.key !== a.outlet || id.known !== a.listed) {
      rejected.push(f);
      continue;
    }
    articles.push({ url, text: a.body, complete: a.complete });
  }
  return { articles, rejected };
}

/**
 * Charge `raw.json` et `newsletters/*.md` d'un dossier du jour ; les fichiers absents comptent pour vide.
 * La portée des newsletters vient de la liste blanche et des éditeurs de newsletters.json (par défaut, ceux du dépôt).
 * `articles/*.md` n'est lu que si `subscriberArticles` est vrai (interrupteur de articles.json) : sinon il est ignoré.
 */
export function loadSourceTexts(dayDir: string, scope?: NewsletterScope, opts: { subscriberArticles?: boolean } = {}): SourceTexts {
  const rawPath = join(dayDir, 'raw.json');
  const articles = existsSync(rawPath)
    ? RawCollectionSchema.parse(JSON.parse(readFileSync(rawPath, 'utf8'))).articles
    : [];
  const nlDir = join(dayDir, 'newsletters');
  const newsletters = existsSync(nlDir)
    ? readdirSync(nlDir)
        .filter((f) => f.endsWith('.md'))
        .sort()
        .map((f) => readFileSync(join(nlDir, f), 'utf8'))
    : [];
  const sc = scope ?? defaultScope();
  const subscriber = opts.subscriberArticles ? loadSubscriberArticles(dayDir, sc.whitelist ?? loadWhitelist(WHITELIST_PATH)).articles : [];
  return buildSourceTexts(articles, newsletters, sc, subscriber);
}

/** Liste blanche et éditeurs de newsletters.json du dépôt ; newsletters.json illisible : aucun éditeur. */
export function defaultScope(whitelist: Whitelist = loadWhitelist(WHITELIST_PATH)): NewsletterScope {
  let publisherDomains = new Set<string>();
  try {
    publisherDomains = new Set(loadNewsletters().newsletters.map((n) => n.domain));
  } catch {
    // newsletters.json illisible : seuls les liens vers la liste blanche comptent.
  }
  return { whitelist, publisherDomains };
}
