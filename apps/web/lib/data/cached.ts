import 'server-only';
import { createClient } from '@supabase/supabase-js';
import { unstable_cache } from 'next/cache';
import type { Lang } from '@daily-brief/schema';
import { parisToday } from '@/lib/dates';
import { supabaseConfig } from '@/lib/env';
import { EDITIONS_TAG } from './cache-tags';
import { SupabaseDataSource } from './supabase';
import type { DataSource, EditionDay, EditionView } from './types';

/**
 * Lecture des éditions mise en cache (cache de données de Next, partagé entre les visiteurs) : le contenu
 * est public depuis 0005, il est donc lu avec un client SANS session (rôle anon, sous RLS), identique pour
 * tous. Deux minutes au plus de retard sur une publication ; une écriture (cases du Vocab, Anki) purge
 * le cache aussitôt (updateTag dans app/actions.ts). Aucune URL signée ici : l'audio et le PDF passent
 * par leurs routes, jamais mises en cache, et leurs URL signées vivent SIGNED_URL_SECONDS.
 */
export const EDITIONS_REVALIDATE_S = 120;

function publicSource(): SupabaseDataSource {
  const { url, anonKey } = supabaseConfig();
  const db = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  return new SupabaseDataSource(db, () => parisToday());
}

const options = { revalidate: EDITIONS_REVALIDATE_S, tags: [EDITIONS_TAG] };
const cachedEdition = unstable_cache((date: string, lang: Lang) => publicSource().edition(date, lang), ['edition-v1'], options);
const cachedLatestDate = unstable_cache((lang: Lang, onOrBefore: string) => publicSource().latestDate(lang, onOrBefore), ['latest-date-v1'], options);

/** Source Supabase de la requête, dont les deux lectures du Brief (édition, dernière date) passent par le cache. */
export class CachedSupabaseDataSource extends SupabaseDataSource {
  override async edition(date: string, lang: Lang): Promise<EditionView | null> {
    return cachedEdition(date, lang);
  }

  override async latestDate(lang: Lang, onOrBefore: string): Promise<string | null> {
    return cachedLatestDate(lang, onOrBefore);
  }
}

/**
 * API publique de Portal OS (app/api/portal/) : mêmes lectures que les pages, avec le même client sans
 * session, gardées 10 minutes (le CDN aussi : `s-maxage=600`). Même étiquette : une écriture les purge.
 */
export const PORTAL_REVALIDATE_S = 600;

const portalOptions = { revalidate: PORTAL_REVALIDATE_S, tags: [EDITIONS_TAG] };
const portalEdition = unstable_cache((date: string, lang: Lang) => publicSource().edition(date, lang), ['portal-edition-v1'], portalOptions);
const portalLatestDate = unstable_cache((lang: Lang, onOrBefore: string) => publicSource().latestDate(lang, onOrBefore), ['portal-latest-date-v1'], portalOptions);
const portalDays = unstable_cache((from: string, to: string) => publicSource().days(from, to), ['portal-days-v1'], portalOptions);

/** Lectures publiques du brief, sans session ni cookie : le contenu, jamais les runs, Threads suivis ou fichiers. */
export type PublicDataSource = Pick<DataSource, 'kind' | 'today' | 'edition' | 'latestDate' | 'days'>;

export function cachedPortalSource(): PublicDataSource {
  return {
    kind: 'supabase',
    today: () => parisToday(),
    edition: (date, lang) => portalEdition(date, lang),
    latestDate: (lang, onOrBefore) => portalLatestDate(lang, onOrBefore),
    days: (from, to): Promise<EditionDay[]> => portalDays(from, to),
  };
}
