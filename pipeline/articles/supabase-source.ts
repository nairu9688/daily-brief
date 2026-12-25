import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { writeAtomic } from '../lib/fs';
import { SOURCES_PATH } from '../lib/sources-mode';
import type { SupabaseClient } from '../supabase/client';
import { articlesSwitch, loadArticlesConfig } from './config';
import { runArticles, type ArticlesIssue, type ArticlesReport, type InlineMessage, type RunArticlesOptions } from './run-articles';

/** Fiches demandées par appel à fiches_du_jour (50 au plus côté SQL) : 25 × 60 000 caractères tiennent sous MAX_RPC_BYTES. */
export const PAGE_SIZE = 25;
/** Garde : 300 dépôts par date au plus (0006_depot_fiches.sql), donc 12 pages pleines, plus une. */
export const MAX_PAGES = 13;

export const FichesPageSchema = z.object({
  fiches: z.array(
    z.object({
      id: z.uuid(),
      subject: z.string(),
      body: z.string().min(1),
      received_at: z.string().min(1),
    }),
  ),
  rejected: z.number().int().min(0),
});

/**
 * Message au format des fichiers `articles/gmail/*.json` (GmailArticleSchema) tiré d'un dépôt : `from` est
 * l'expéditeur configuré (le jeton de dépôt a déjà authentifié l'agent), `date` l'heure de réception (ordre
 * des plafonds), `text` le corps exact déposé.
 */
export type DepositMessage = { id: string; from: string; subject: string; date: string; text: string };

/** Toutes les fiches acceptées d'une date, page par page (ordre de réception), et le nombre de dépôts refusés. */
export async function fetchDeposits(client: SupabaseClient, date: string, sender: string, opts: { signal?: AbortSignal } = {}): Promise<{ messages: DepositMessage[]; rejected: number }> {
  const messages: DepositMessage[] = [];
  const seen = new Set<string>();
  let rejected = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = await client.rpc('fiches_du_jour', { p_date: date, p_offset: page * PAGE_SIZE, p_limit: PAGE_SIZE }, FichesPageSchema, { signal: opts.signal });
    rejected = r.rejected;
    for (const f of r.fiches) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      messages.push({ id: f.id, from: sender, subject: f.subject, date: f.received_at, text: f.body });
    }
    if (r.fiches.length < PAGE_SIZE) break;
  }
  return { messages, rejected };
}

/** Remplace le contenu de `out/<date>/articles/supabase/` par un fichier `<id>.json` par dépôt. */
export function writeDepositsDir(outDir: string, date: string, messages: DepositMessage[]): void {
  const dir = join(outDir, date, 'articles', 'supabase');
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) if (f.endsWith('.json')) rmSync(join(dir, f));
  for (const m of messages) writeAtomic(join(dir, `${m.id}.json`), JSON.stringify(m, null, 2) + '\n');
}

export type RunFromSupabaseOptions = Omit<RunArticlesOptions, 'origin' | 'messages' | 'prelude'> & {
  /** Client Supabase (clé service) ; null si la configuration manque (`clientError` dit pourquoi). */
  client: SupabaseClient | null;
  clientError?: string;
  signal?: AbortSignal;
};

/**
 * `brief:articles` avec les dépôts Supabase : relève les fiches acceptées de la date par la clé service, les écrit
 * dans `articles/supabase/<id>.json` (en essai à blanc : en mémoire seulement), puis lance `runArticles` sur ces
 * messages, qui les contrôle exactement comme ceux de Gmail. Interrupteur éteint (hors essai à blanc) : aucun
 * appel. Supabase indisponible : code 2, et une copie déjà relevée ce jour-là est lue si elle existe.
 */
export async function runArticlesFromSupabase(opts: RunFromSupabaseOptions): Promise<{ exitCode: 0 | 2; report: ArticlesReport }> {
  const dryRun = opts.dryRun ?? false;
  const base: RunArticlesOptions = { ...opts, origin: 'supabase' };
  const sw = articlesSwitch(opts.configPath, opts.sourcesPath ?? SOURCES_PATH);
  if (!sw.enabled && !dryRun) return runArticles(base);
  let sender: string;
  try {
    sender = loadArticlesConfig(opts.configPath).sender;
  } catch {
    return runArticles(base); // runArticles signale la configuration invalide (code 2)
  }
  const issues: ArticlesIssue[] = [];
  if (!opts.client) {
    issues.push({ level: 'error', message: `Supabase indisponible (${opts.clientError ?? 'configuration absente'}) : fiches déposées non relevées` });
    return runArticles({ ...base, prelude: { issues, fatal: true } });
  }
  try {
    const { messages, rejected } = await fetchDeposits(opts.client, opts.date, sender, { signal: opts.signal });
    if (rejected > 0) issues.push({ level: 'warning', message: `${rejected} dépôt(s) refusé(s) par deposer_fiche ce jour-là (voir bilan_fiches) : non relus` });
    const deposits = { accepted: messages.length, rejected };
    if (dryRun) {
      const inline: InlineMessage[] = messages.map((m) => ({ file: `${m.id}.json`, data: m }));
      return runArticles({ ...base, messages: inline, prelude: { issues, deposits } });
    }
    writeDepositsDir(opts.outDir, opts.date, messages);
    return runArticles({ ...base, prelude: { issues, deposits } });
  } catch (e) {
    issues.push({ level: 'error', message: `relève des fiches Supabase impossible : ${(e as Error).message}${dryRun ? '' : ' ; copie déjà relevée ce jour-là lue si elle existe'}` });
    return runArticles({ ...base, ...(dryRun ? { messages: [] } : {}), prelude: { issues, fatal: true } });
  }
}
