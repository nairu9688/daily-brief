import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { SOURCES_PATH, sourcesMode, type SourceMode } from '../lib/sources-mode';

export const ARTICLES_PATH = fileURLToPath(new URL('../config/articles.json', import.meta.url));

/**
 * Bornes des plafonds (25/12/2026, mode abonnés : les fiches deviennent la source principale). Le plafond
 * réel est par rubrique et par édition (maxPerRubric, 6 livré) ; maxPerDay n'est qu'une garde de sécurité (150 livré).
 */
export const MAX_PER_DAY = 300;
export const MAX_PER_RUBRIC = 20;

const Domain = z.string().regex(/^(?!www\.)[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'domaine en minuscules, sans www., @ ni chemin');

export const ArticlesConfigSchema = z.strictObject({
  note: z.string().optional(),
  /** Interrupteur du mode classique : à false, la routine saute l'étape, brief:articles n'écrit rien et brief:verify ignore `articles/`. En mode abonnés (sources.json), les fiches sont toujours lues. */
  enabled: z.boolean(),
  /** Seule adresse From acceptée : celle de Naïm, qui s'envoie les fiches à lui-même. */
  sender: z.email().transform((s) => s.toLowerCase()),
  /** Libellé du filtre Gmail (docs/setup-articles.md) ; la routine cherche par sujet dans les envoyés. */
  gmailLabel: z.string().min(1),
  /** Garde de sécurité : fiches gardées par jour, au plus, toutes éditions et rubriques confondues. */
  maxPerDay: z.number().int().min(1).max(MAX_PER_DAY),
  /** Fiches gardées par rubrique et par édition (FR, EN, ES), dans l'ordre de réception. */
  maxPerRubric: z.number().int().min(1).max(MAX_PER_RUBRIC),
  /** Taille maximale d'une fiche (caractères) : au-delà, elle est ignorée, jamais tronquée. */
  maxTextChars: z.number().int().min(1000).max(200_000),
  /** Noms de média (sans « (via <canal>) ») absents de whitelist.json → domaine de la liste blanche. */
  outletAliases: z.record(z.string().min(1), Domain).default({}),
});

export type ArticlesConfig = z.infer<typeof ArticlesConfigSchema>;

export function loadArticlesConfig(path: string = ARTICLES_PATH): ArticlesConfig {
  return ArticlesConfigSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

/**
 * Interrupteur effectif des fiches abonnés : toujours activé en mode abonnés (pipeline/config/sources.json),
 * sinon `enabled` de articles.json. Une configuration illisible compte comme éteinte (`error` dit pourquoi).
 */
export function articlesSwitch(path: string = ARTICLES_PATH, sourcesPath: string = SOURCES_PATH): { enabled: boolean; mode: SourceMode; error?: string } {
  const { mode, error: modeError } = sourcesMode(sourcesPath);
  try {
    const enabled = loadArticlesConfig(path).enabled || mode === 'abonnes';
    return { enabled, mode, ...(modeError ? { error: `sources.json : ${modeError}` } : {}) };
  } catch (e) {
    return { enabled: false, mode, error: e instanceof z.ZodError ? e.issues.map((i) => i.message).slice(0, 3).join(' ; ') : (e as Error).message };
  }
}
