import { getPublicDataSource } from '@/lib/data';
import { isIsoDate } from '@/lib/dates';
import { isLang } from '@/lib/edition-choice';
import { PORTAL_DEFAULT_LANG, portalEdition, portalJson, portalOptions } from '@/lib/portal';

/**
 * GET /api/portal/edition?date=AAAA-MM-JJ&lang=fr|en|es : une édition du brief pour Portal OS (lecture
 * publique, sans session). Sans date : la dernière édition publiée de la langue (fr par défaut).
 * 400 : paramètre invalide ; 404 : aucune édition ; 503 : base indisponible (jamais en cache).
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const rawLang = params.get('lang');
  const rawDate = params.get('date');
  if (rawLang !== null && !isLang(rawLang)) return portalJson({ error: 'lang : fr, en ou es' }, 400);
  if (rawDate !== null && !isIsoDate(rawDate)) return portalJson({ error: 'date : AAAA-MM-JJ' }, 400);
  const lang = rawLang ?? PORTAL_DEFAULT_LANG;
  try {
    const ds = getPublicDataSource();
    const date = rawDate ?? (await ds.latestDate(lang, ds.today()));
    const edition = date ? await ds.edition(date, lang) : null;
    if (!edition) return portalJson({ error: 'aucune édition publiée' }, 404);
    const [day] = await ds.days(edition.date, edition.date);
    return portalJson(portalEdition(edition, day?.langs ?? [edition.lang]));
  } catch (e) {
    console.error('api/portal/edition :', e instanceof Error ? e.message : e);
    return portalJson({ error: 'données indisponibles' }, 503);
  }
}

export const OPTIONS = portalOptions;
