import type { Divergence, Lang, MapSpec, MorningBriefItem, Prepa, Quote, RubricKey, Stat } from '@daily-brief/schema';
import type { EditionDay, EditionView, StoryView } from '@/lib/data/types';

/**
 * API publique en lecture seule pour Portal OS (/api/portal/edition et /api/portal/editions). Ce module
 * ne fait que mettre en forme ce que lisent déjà les pages : seulement le contenu public du brief. Rien
 * de la page Santé (runs), des Threads (suivi, lien vers la frise), du Vocab personnel (cases cochées,
 * statut Anki, identifiants) ni de l'audio et du PDF (URL signées).
 */

export const PORTAL_DEFAULT_LANG: Lang = 'fr';
export const PORTAL_DEFAULT_LIMIT = 14;
export const PORTAL_MAX_LIMIT = 60;

export type PortalSource = { outlet: string; url: string };
export type PortalBrief = { outlet: string; title: string; url: string };

/**
 * Visuel allégé. Carte : légende, projection et lieux (noms, coordonnées, valeurs), sans aucune géométrie :
 * le fond de carte (world-atlas) n'est jamais envoyé. Photo : image Wikimedia Commons et son crédit.
 */
export type PortalVisual =
  | { type: 'map'; caption: string; projection: MapSpec['projection']; places: MapSpec['places'] }
  | { type: 'photo'; query: string; photo: { src: string; width: number; height: number; author: string; license: string; licenseUrl: string | null; pageUrl: string } | null };

export type PortalStory = {
  id: string;
  kicker: string;
  title: string;
  summary: string;
  stats: Stat[];
  quote: Quote | null;
  divergences: Divergence[];
  visual: PortalVisual;
  prepa: Prepa | null;
  sources: PortalSource[];
};

export type PortalSection = { key: RubricKey; title: string; stories: PortalStory[]; briefs: PortalBrief[] };

export type PortalEdition = {
  date: string;
  lang: Lang;
  /** Langues publiées ce jour-là. */
  langs: Lang[];
  headline: string;
  light: boolean;
  generatedAt: string;
  morningBrief: MorningBriefItem[];
  sections: PortalSection[];
  vocab: { title: string; words: { term: string; pos: string; translation: string; example: string }[] } | null;
};

export type PortalDay = { date: string; langs: Lang[]; light: Lang[] };

export function portalVisual(v: StoryView['visual']): PortalVisual {
  if (v.type === 'map') return { type: 'map', caption: v.caption, projection: v.map.projection, places: v.map.places };
  const p = v.photo;
  return {
    type: 'photo',
    query: v.query,
    photo: p ? { src: p.src, width: p.width, height: p.height, author: p.author, license: p.license, licenseUrl: p.licenseUrl ?? null, pageUrl: p.pageUrl } : null,
  };
}

/** Champs listés un à un (jamais de copie de l'objet) : un champ ajouté plus tard au modèle n'est pas exposé par mégarde. */
export function portalStory(s: StoryView): PortalStory {
  return {
    id: s.id,
    kicker: s.kicker,
    title: s.title,
    summary: s.summary,
    // Chiffres et citation gardent leur lien de source (R5, R6) : public, c’est la preuve de l’affirmation.
    stats: s.stats.map((x) => ({ value: x.value, label: x.label, sourceUrl: x.sourceUrl })),
    quote: s.quote ? { text: s.quote.text, speaker: s.quote.speaker, translation: s.quote.translation, sourceUrl: s.quote.sourceUrl } : null,
    divergences: s.divergences.map((d) => ({ metric: d.metric, a: { value: d.a.value, by: d.a.by }, b: { value: d.b.value, by: d.b.by } })),
    visual: portalVisual(s.visual),
    prepa: s.prepa ? { subject: s.prepa.subject, text: s.prepa.text } : null,
    sources: s.sources.map((x) => ({ outlet: x.outlet, url: x.url })),
  };
}

export function portalEdition(e: EditionView, langs: Lang[]): PortalEdition {
  return {
    date: e.date,
    lang: e.lang,
    langs: langs.includes(e.lang) ? langs : [...langs, e.lang],
    headline: e.headline,
    light: e.light,
    generatedAt: e.generatedAt,
    morningBrief: e.morningBrief.map((m) => ({ lead: m.lead, text: m.text, rubric: m.rubric, ...(m.storyId ? { storyId: m.storyId } : {}) })),
    sections: e.sections.map((sec) => ({
      key: sec.key,
      title: sec.title,
      stories: sec.stories.map(portalStory),
      briefs: sec.briefs.map((b) => ({ outlet: b.outlet, title: b.title, url: b.url })),
    })),
    vocab: e.vocab ? { title: e.vocab.title, words: e.vocab.words.map((w) => ({ term: w.term, pos: w.pos, translation: w.translation, example: w.example })) } : null,
  };
}

/** Jours de l'archive, du plus récent au plus ancien, `limit` au plus. */
export function portalDays(days: EditionDay[], limit: number): PortalDay[] {
  return [...days]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, limit)
    .map((d) => ({ date: d.date, langs: [...d.langs], light: [...d.light] }));
}

/** `?limit=` : entier de 1 à PORTAL_MAX_LIMIT (absent : PORTAL_DEFAULT_LIMIT) ; null si invalide. */
export function parseLimit(raw: string | null): number | null {
  if (raw === null || raw === '') return PORTAL_DEFAULT_LIMIT;
  if (!/^\d{1,3}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= PORTAL_MAX_LIMIT ? n : null;
}

/** En-têtes communs : CORS ouvert (lecture seule, aucun cookie lu), cache CDN de 10 minutes. */
export const PORTAL_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'public, s-maxage=600',
  // Réponse JSON : rien à exécuter ni à encadrer (la CSP à nonce des pages ne la concerne pas).
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
};

export function portalJson(body: unknown, status = 200): Response {
  // Erreur du serveur (base indisponible) : jamais gardée en cache.
  const headers = status >= 500 ? { ...PORTAL_HEADERS, 'Cache-Control': 'no-store' } : PORTAL_HEADERS;
  return Response.json(body, { status, headers });
}

/** Pré-vérification CORS : GET seul, sans en-tête particulier. */
export function portalOptions(): Response {
  return new Response(null, {
    status: 204,
    headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Max-Age': '86400' },
  });
}
