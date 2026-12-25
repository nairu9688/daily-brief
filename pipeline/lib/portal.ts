import { createHash } from 'node:crypto';

/**
 * URL stables des fiches abonnés d'un média **hors liste blanche** lu sans URL d'origine (Europresse, e-sidoc,
 * Cafeyn) : `https://www.<portail>/?doc=<id>&media=<slug>`, sur le vrai domaine du portail. Le slug du nom du
 * média sert de clé (R3 compte chaque média à part) ; le pays est inconnu : l'édition vient de la langue de la
 * fiche, et R2 n'accepte une telle source que par ce canal (fiche abonnée du jour). Une telle URL n'est jamais
 * lisible ailleurs : le portail n'est pas dans la liste blanche (R1).
 */
export const PORTAL_HOSTS = { europresse: 'europresse.com', 'e-sidoc': 'esidoc.fr', cafeyn: 'cafeyn.co' } as const;
export type Portal = keyof typeof PORTAL_HOSTS;

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Slug d'un nom de média : minuscules sans accents, tirets ; 60 caractères au plus ; vide si rien ne reste. */
export function slugOf(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
}

const fold = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

export function portalUrl(portal: Portal, slug: string, title: string, date: string): string {
  const id = createHash('sha256').update(`${slug}\n${fold(title)}\n${date}`).digest('hex').slice(0, 12);
  return `https://www.${PORTAL_HOSTS[portal]}/?doc=${id}&media=${slug}`;
}

/** Slug du média d'une URL stable de portail (forme exacte de portalUrl, `www.` facultatif) ; null pour toute autre URL. */
export function portalMediaOf(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (u.protocol !== 'https:' || !(Object.values(PORTAL_HOSTS) as string[]).includes(host) || u.pathname !== '/') return null;
  const keys = [...u.searchParams.keys()].sort();
  const doc = u.searchParams.get('doc');
  const media = u.searchParams.get('media');
  if (keys.join(',') !== 'doc,media' || !doc || !/^[0-9a-f]{12}$/.test(doc) || !media || !SLUG.test(media)) return null;
  return media;
}
