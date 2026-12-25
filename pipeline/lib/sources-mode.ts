import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export const SOURCES_PATH = fileURLToPath(new URL('../config/sources.json', import.meta.url));

/**
 * « classique » : comportement d'avant le 25/12/2026. « abonnes » : les fiches de l'agent abonné sont la
 * source principale ; Exa, Webz, Google News, GDELT et TheNewsAPI coupés, newsletters sautées, flux RSS de secours seulement.
 */
export const SOURCE_MODES = ['classique', 'abonnes'] as const;
export type SourceMode = (typeof SOURCE_MODES)[number];

export const SourcesConfigSchema = z.strictObject({
  note: z.string().optional(),
  mode: z.enum(SOURCE_MODES),
  abonnes: z.strictObject({
    /** Flux RSS gardés en secours en mode abonnés : URL exactes de feeds.json. */
    rssBackup: z
      .array(z.url({ protocol: /^https$/ }))
      .min(1)
      .max(20)
      .refine((l) => new Set(l).size === l.length, { message: 'flux de secours en double' }),
  }),
});
export type SourcesConfig = z.infer<typeof SourcesConfigSchema>;

export function loadSourcesConfig(path: string = SOURCES_PATH): SourcesConfig {
  return SourcesConfigSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

/**
 * Mode en vigueur. Fichier absent : « classique » (comportement d'avant), sans erreur. Fichier illisible :
 * « classique » aussi, avec la raison dans `error` (la routine le signale, rien ne casse).
 */
export function sourcesMode(path: string = SOURCES_PATH): { mode: SourceMode; config: SourcesConfig | null; error?: string } {
  if (!existsSync(path)) return { mode: 'classique', config: null };
  try {
    const config = loadSourcesConfig(path);
    return { mode: config.mode, config };
  } catch (e) {
    return { mode: 'classique', config: null, error: e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join('.')} ${i.message}`).slice(0, 3).join(' ; ') : (e as Error).message };
  }
}

export const MODE_LABEL: Record<SourceMode, string> = { classique: 'classique', abonnes: 'abonnés' };
