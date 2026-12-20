import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { RUBRIC_KEYS, type RubricKey } from '@daily-brief/schema';

const PerLang = <T extends z.ZodType>(t: T) => z.strictObject({ fr: t, en: t, es: t });
const Ms = z.number().int().positive();

/** Plafond quotidien TheNewsAPI : 90 requêtes sur les 100 du plan gratuit (spec §4.1). */
export const THENEWSAPI_DAILY_CAP = 90;

const BudgetSchema = z
  .strictObject({
    total: z.number().int().min(0).max(THENEWSAPI_DAILY_CAP),
    fr: z.number().int().min(0),
    en: z.number().int().min(0),
    es: z.number().int().min(0),
    similar: z.number().int().min(0),
  })
  .refine((b) => b.fr + b.en + b.es + b.similar <= b.total, { message: 'la somme des postes dépasse le total' });

/** Rubriques Google News (`/rss/headlines/section/topic/<NOM>`, redirigé vers l'identifiant de la langue). */
export const GOOGLE_NEWS_TOPICS = ['WORLD', 'NATION', 'BUSINESS', 'TECHNOLOGY', 'ENTERTAINMENT', 'SPORTS', 'SCIENCE', 'HEALTH'] as const;

const TopicSchema = z.enum(GOOGLE_NEWS_TOPICS).nullable();

/** Édition Google News : `hl` (langue d'interface), `gl` (pays), `ceid` (« pays:langue »). */
const GoogleNewsEditionSchema = z.strictObject({
  hl: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/),
  gl: z.string().regex(/^[A-Z]{2}$/),
  ceid: z.string().regex(/^[A-Z]{2}:[a-z]{2}(-[A-Za-z]+)?$/),
});

/** GDELT demande au plus une requête toutes les 5 secondes (réponse 429 sinon). */
export const GDELT_MIN_INTERVAL_MS = 5000;

const SourceSchema = z.enum(['thenewsapi', 'exa', 'googlenews', 'gdelt']);

export const CollectConfigSchema = z
  .strictObject({
  note: z.string().optional(),
  /** Découverte principale : sans candidat, la collecte est « dégradée » ; Webz complète les langues où elle reste sous `webz.fallbackBelow`. */
  primary: SourceSchema,
  windowHours: z.number().int().min(1).max(72),
  lightThreshold: z.number().int().min(1),
  thenewsapi: z.strictObject({
    /** Faux : TheNewsAPI n'est jamais appelée et `THENEWSAPI_KEY` n'est pas demandée (arrêtée le 20/12/2026 : quota épuisé chaque matin). */
    enabled: z.boolean(),
    limit: z.number().int().min(1).max(100),
    timeoutMs: Ms,
    locales: PerLang(z.string().regex(/^[a-z]{2}(,[a-z]{2})*$/)),
    budget: BudgetSchema,
  }),
  exa: z.strictObject({
    timeoutMs: Ms,
    numResults: z.number().int().min(1).max(100),
    maxRequests: z.number().int().min(0),
    fullDomains: PerLang(z.array(z.string().min(1))),
  }),
  webz: z.strictObject({
    timeoutMs: Ms,
    fallbackBelow: z.number().int().min(0),
    maxRequests: z.number().int().min(0),
    queries: PerLang(z.string().min(1)),
  }),
  /**
   * Google News RSS, sans clé : découverte seulement. Les liens news.google.com/rss/articles/… sont opaques (pas d'URL
   * d'éditeur sans exécuter de JavaScript) : un titre est soit rapproché d'un article déjà collecté, soit recherché
   * chez son éditeur (domaine de `<source url>`, liste blanche) par Exa, au plus `lookups.max` recherches.
   */
  googlenews: z.strictObject({
    enabled: z.boolean(),
    timeoutMs: Ms,
    maxBytes: z.number().int().positive().max(5_000_000),
    maxRequests: z.number().int().min(0).max(60),
    concurrency: z.number().int().min(1).max(4),
    maxItemsPerFeed: z.number().int().positive().max(100),
    editions: PerLang(z.array(GoogleNewsEditionSchema).min(1).max(2)),
    /** Rubrique lue par un flux de rubrique Google News (nom de `GOOGLE_NEWS_TOPICS`) ; null : recherche sur les mots-clés de rubriques.json. */
    topics: z.strictObject(Object.fromEntries(RUBRIC_KEYS.map((k) => [k, TopicSchema])) as Record<RubricKey, typeof TopicSchema>),
    lookups: z.strictObject({ max: z.number().int().min(0).max(40), numResults: z.number().int().min(1).max(10), minSimilarity: z.number().min(0.3).max(1) }),
  }),
  /** GDELT DOC 2.0 (`mode=ArtList`), sans clé : URL d'articles, texte lu ensuite par fulltext.ts pour les domaines full seulement (R1). */
  gdelt: z.strictObject({
    enabled: z.boolean(),
    timeoutMs: Ms,
    maxBytes: z.number().int().positive().max(5_000_000),
    maxRequests: z.number().int().min(0).max(12),
    minIntervalMs: z.number().int().min(GDELT_MIN_INTERVAL_MS),
    maxRecords: z.number().int().min(1).max(250),
    queries: PerLang(z.array(z.string().min(1).max(500)).max(4)),
  }),
  rss: z.strictObject({ timeoutMs: Ms, maxBytes: z.number().int().positive(), maxItemsPerFeed: z.number().int().positive() }),
  fulltext: z.strictObject({
    timeoutMs: Ms,
    maxBytes: z.number().int().positive(),
    minChars: z.number().int().min(0),
    concurrency: z.number().int().min(1).max(16),
    maxFetches: z.number().int().min(0),
    deadlineMs: Ms,
  }),
})
  .refine((c) => c.primary === 'exa' || c[c.primary].enabled, { message: 'la découverte principale doit être une source activée', path: ['primary'] });

export type CollectConfig = z.infer<typeof CollectConfigSchema>;
export type BudgetBucket = 'fr' | 'en' | 'es' | 'similar';

export function loadCollectConfig(path: string): CollectConfig {
  return CollectConfigSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}
