import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const ARTICLES_PATH = fileURLToPath(new URL('../config/articles.json', import.meta.url));

/** Plafonds fixés avec Naïm (20/12/2026) : 15 articles par jour au plus, dont 8 venus d'Europresse. */
export const MAX_PER_DAY = 15;
export const MAX_EUROPRESSE = 8;

const Domain = z.string().regex(/^(?!www\.)[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'domaine en minuscules, sans www., @ ni chemin');

export const ArticlesConfigSchema = z.strictObject({
  note: z.string().optional(),
  /** Interrupteur : à false, la routine saute l'étape, brief:articles n'écrit rien et brief:verify ignore `articles/`. */
  enabled: z.boolean(),
  /** Seule adresse From acceptée : celle de Naïm, qui s'envoie les articles à lui-même. */
  sender: z.email().transform((s) => s.toLowerCase()),
  /** Libellé du filtre Gmail (docs/setup-articles.md) ; la routine cherche par sujet dans les envoyés. */
  gmailLabel: z.string().min(1),
  maxPerDay: z.number().int().min(1).max(MAX_PER_DAY),
  maxEuropresse: z.number().int().min(0).max(MAX_EUROPRESSE),
  /** Taille maximale d'un texte (caractères) : au-delà, l'article est ignoré, jamais tronqué. */
  maxTextChars: z.number().int().min(1000).max(200_000),
  /** Noms de média (sans « (via Europresse) ») absents de whitelist.json → domaine de la liste blanche. */
  outletAliases: z.record(z.string().min(1), Domain).default({}),
});

export type ArticlesConfig = z.infer<typeof ArticlesConfigSchema>;

export function loadArticlesConfig(path: string = ARTICLES_PATH): ArticlesConfig {
  return ArticlesConfigSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

/** État de l'interrupteur ; une configuration illisible compte comme éteinte (`error` dit pourquoi). */
export function articlesSwitch(path: string = ARTICLES_PATH): { enabled: boolean; error?: string } {
  try {
    return { enabled: loadArticlesConfig(path).enabled };
  } catch (e) {
    return { enabled: false, error: e instanceof z.ZodError ? e.issues.map((i) => i.message).slice(0, 3).join(' ; ') : (e as Error).message };
  }
}
