import 'server-only';
import { cache } from 'react';
import { LANGS, type Lang } from '@daily-brief/schema';
import { parisToday } from '@/lib/dates';
import { fixtureMode, fixtureToday } from '@/lib/env';
import { createSupabase } from '@/lib/supabase/server';
import { FixtureDataSource } from './fixture';
import { CachedSupabaseDataSource, cachedPortalSource, type PublicDataSource } from './cached';
import type { DataSource } from './types';

/** FIXTURE_LIGHT=es,en : éditions allégées du mode fixture (tests du bandeau). */
const fixtureLight = (): Lang[] => (process.env.FIXTURE_LIGHT ?? '').split(',').filter((l): l is Lang => (LANGS as readonly string[]).includes(l));

/** Source de données de la requête : fixtures/ si FIXTURE=1, sinon Supabase avec la session (éditions en cache, voir ./cached). */
export const getDataSource = cache(async (): Promise<DataSource> => {
  if (fixtureMode()) return new FixtureDataSource({ today: fixtureToday(), light: fixtureLight() });
  return new CachedSupabaseDataSource(await createSupabase(), () => parisToday());
});

/**
 * Source de l'API publique (app/api/portal/) : fixtures/ si FIXTURE=1, sinon Supabase SANS session (aucun
 * cookie lu : la réponse est la même pour tous et peut être mise en cache par le CDN), cache de 10 minutes.
 */
export function getPublicDataSource(): PublicDataSource {
  if (fixtureMode()) return new FixtureDataSource({ today: fixtureToday(), light: fixtureLight() });
  return cachedPortalSource();
}
