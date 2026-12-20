import { getPublicDataSource } from '@/lib/data';
import { addDays } from '@/lib/dates';
import { parseLimit, portalDays, portalJson, portalOptions } from '@/lib/portal';

/**
 * GET /api/portal/editions?limit=14 : les derniers jours publiés pour l'archive de Portal OS, du plus
 * récent au plus ancien : [{ date, langs, light }]. `limit` : 1 à 60 (14 par défaut). La recherche porte
 * sur les 2 × limit + 31 derniers jours (3 lignes par jour au plus : bien sous les 1 000 lignes de PostgREST).
 */
export async function GET(request: Request) {
  const limit = parseLimit(new URL(request.url).searchParams.get('limit'));
  if (limit === null) return portalJson({ error: 'limit : entier de 1 à 60' }, 400);
  try {
    const ds = getPublicDataSource();
    const today = ds.today();
    return portalJson(portalDays(await ds.days(addDays(today, -(2 * limit + 31)), today), limit));
  } catch (e) {
    console.error('api/portal/editions :', e instanceof Error ? e.message : e);
    return portalJson({ error: 'données indisponibles' }, 503);
  }
}

export const OPTIONS = portalOptions;
