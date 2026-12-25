import { existsSync, readFileSync, statSync } from 'node:fs';
import { parseEnv } from 'node:util';
import type { SourceMode } from '../lib/sources-mode';

/** Variables sans lesquelles `brief:context` et `brief:publish` sortent avec le code 2. */
export const REQUIRED_ENV = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'] as const;
/** Variables dont l'absence dégrade le brief (source, audio ou Drive coupés), sans le bloquer. */
export const OPTIONAL_ENV = ['EXA_API_KEY', 'WEBZ_TOKEN', 'GOOGLE_TTS_API_KEY', 'APPS_SCRIPT_URL', 'APPS_SCRIPT_TOKEN'] as const;
/** Clés des sources coupées en mode abonnés (pipeline/config/sources.json) : information seulement dans ce mode. */
export const ABONNES_DORMANT_ENV = new Set<string>(['EXA_API_KEY', 'WEBZ_TOKEN']);
const ABONNES_WHY = 'facultative en mode abonnés : Exa et Webz coupés, pipeline/config/sources.json';
/** Variables d'une source désactivée : leur absence n'est pas un avertissement (TheNewsAPI, arrêtée le 20/12/2026, peut être réactivée). */
export const DORMANT_ENV: Record<string, string> = {
  THENEWSAPI_KEY: 'facultative : TheNewsAPI est désactivée dans pipeline/config/collect.json',
};
/** Variables qui ne servent plus : signalées pour qu'on les retire de Vault, jamais exigées. */
export const RETIRED_ENV: Record<string, string> = {
  PEXELS_API_KEY: 'plus utilisée (photos Wikimedia Commons, sans clé), à retirer de Vault',
};
const KNOWN = new Set<string>([...REQUIRED_ENV, ...OPTIONAL_ENV, ...Object.keys(DORMANT_ENV), 'FFMPEG_PATH']);
/** Forme d'un nom de variable affichable. */
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;

export type EnvCheck = {
  exitCode: 0 | 2;
  /** Une ligne par variable : nom et état, jamais la valeur. */
  lines: string[];
};

/**
 * `npm run env:check` : contrôle le `.env` écrit par la routine (pipeline/run/env-from-vault.md)
 * sans jamais afficher une valeur. Code 0 si les variables obligatoires sont là, 2 sinon.
 */
export function checkEnvFile(path = '.env', opts: { mode?: SourceMode } = {}): EnvCheck {
  if (!existsSync(path)) return { exitCode: 2, lines: [`${path} absent : suivre pipeline/run/env-from-vault.md`] };
  let vars: Record<string, string>;
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
    vars = parseEnv(text) as Record<string, string>;
  } catch (e) {
    return { exitCode: 2, lines: [`${path} illisible (${(e as NodeJS.ErrnoException).code ?? 'erreur de lecture'})`] };
  }
  const state = (name: string) => (vars[name] === undefined ? 'absente' : vars[name].trim() === '' ? 'vide' : 'présente');
  const lines: string[] = [];
  let missing = 0;
  for (const name of REQUIRED_ENV) {
    const s = state(name);
    if (s !== 'présente') missing++;
    lines.push(`${s === 'présente' ? 'ok ' : 'ERREUR'} ${name} : ${s}${s === 'présente' ? '' : ' (obligatoire)'}`);
  }
  for (const name of OPTIONAL_ENV) {
    const s = state(name);
    if (opts.mode === 'abonnes' && ABONNES_DORMANT_ENV.has(name)) lines.push(`${s === 'présente' ? 'ok ' : 'info'} ${name} : ${s} (${ABONNES_WHY})`);
    else lines.push(`${s === 'présente' ? 'ok ' : 'avertissement'} ${name} : ${s}`);
  }
  for (const [name, why] of Object.entries(DORMANT_ENV)) {
    const s = state(name);
    lines.push(`${s === 'présente' ? 'ok ' : 'info'} ${name} : ${s} (${why})`);
  }
  const url = vars.SUPABASE_URL?.trim();
  if (url && !/^https:\/\/[a-z0-9]+\.supabase\.co\/?$/.test(url)) lines.push('avertissement SUPABASE_URL : forme inattendue (https://<référence>.supabase.co attendu)');
  // Un nom n'est affiché que s'il a la forme d'une variable : un nom d'une autre forme peut être une valeur collée par erreur.
  const fileLines = text.split(/\r?\n/);
  for (const name of Object.keys(vars)) {
    if (KNOWN.has(name)) continue;
    if (Object.hasOwn(RETIRED_ENV, name)) {
      lines.push(`avertissement ${name} : ${RETIRED_ENV[name]}`);
      continue;
    }
    if (ENV_NAME.test(name)) {
      lines.push(`avertissement ${name} : variable inconnue du pipeline`);
      continue;
    }
    const at = fileLines.findIndex((l) => {
      const t = l.trimStart().replace(/^export\s+/, '');
      return t.startsWith(name) && /^\s*=/.test(t.slice(name.length));
    });
    lines.push(`avertissement ${at >= 0 ? `ligne ${at + 1}` : 'une ligne'} inattendue`);
  }
  if (process.platform !== 'win32' && (statSync(path).mode & 0o077) !== 0) lines.push(`avertissement ${path} : lisible par d'autres comptes (chmod 600 ${path})`);
  return { exitCode: missing > 0 ? 2 : 0, lines };
}
