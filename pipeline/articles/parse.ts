import { IsoDateSchema } from '@daily-brief/schema';
import { tryNormalizeUrl } from '../lib/url';
import { outletOf, type OutletIdentity, type Whitelist } from '../lib/whitelist';

/** Préfixe des sujets fixé avec Naïm : `[DB-article] AAAA-MM-JJ · <Source> · <Titre>`. */
export const SUBJECT_PREFIX = '[DB-article]';

/** Rubriques du format de l'agent → clés du schéma (les neuf rubriques du brief). */
export const RUBRICS = {
  politique: 'pol',
  international: 'int',
  économie: 'eco',
  entreprise: 'ent',
  droit: 'dro',
  tech: 'tec',
  environnement: 'env',
  culture: 'cul',
  sport: 'spo',
} as const;
export type RubricLabel = keyof typeof RUBRICS;

/**
 * Canaux d'accès de l'école sans URL d'origine stable : la Source se termine par « (via <canal>) » et
 * `URL:` peut être le nom du canal. `param` : clé de l'URL stable `https://<domaine du journal>/?<param>=<id>`.
 */
export const CHANNELS = {
  europresse: { name: 'Europresse', param: 'europresse', hosts: ['europresse.com'] },
  'e-sidoc': { name: 'e-sidoc', param: 'esidoc', hosts: ['esidoc.fr'] },
  cafeyn: { name: 'Cafeyn', param: 'cafeyn', hosts: ['cafeyn.co', 'cafeyn.com'] },
} as const;
export type Channel = keyof typeof CHANNELS;

/** Nom de canal écrit par l'agent (`europresse`, `e-sidoc` ou `esidoc`, `cafeyn`, casse libre) ; null sinon. */
export function channelWord(s: string): Channel | null {
  const w = s.trim().toLowerCase();
  if (w === 'europresse') return 'europresse';
  if (w === 'e-sidoc' || w === 'esidoc') return 'e-sidoc';
  if (w === 'cafeyn') return 'cafeyn';
  return null;
}

const VIA = /\s*\(\s*via\s+([^()]+?)\s*\)\s*$/i;

/** Canal d'une Source (« Les Échos (via Europresse) », « Le Point (via e-sidoc) », « Télérama (via Cafeyn) ») ; null : lu en direct. */
export function channelOf(source: string): Channel | null {
  const m = VIA.exec(source);
  return m ? channelWord(m[1]) : null;
}

/** Nom du média d'une Source, sans « (via <canal>) » d'un canal connu. */
export function outletNameOf(source: string): string {
  return (channelOf(source) ? source.replace(VIA, '') : source).replace(/\s+/g, ' ').trim();
}

/** Canal d'un lien de session (nouveau.europresse.com, *.esidoc.fr, cafeyn.co) ; null sinon. */
export function channelOfHost(host: string): Channel | null {
  for (const [c, def] of Object.entries(CHANNELS) as [Channel, (typeof CHANNELS)[Channel]][]) {
    if (def.hosts.some((h) => host === h || host.endsWith(`.${h}`))) return c;
  }
  return null;
}

/**
 * Édition d'une fiche (R2) : FR pour une fiche en français, EN pour une fiche en anglais, ES pour une fiche
 * en espagnol d'un média espagnol. Une fiche en espagnol d'un média non espagnol ne sert qu'à l'édition FR (toute source).
 */
export function editionOf(lang: 'fr' | 'en' | 'es', country: string | undefined): 'fr' | 'en' | 'es' {
  if (lang === 'es') return country === 'ES' ? 'es' : 'fr';
  return lang;
}

/** Clés de l'en-tête, dans l'ordre du format ; chacune une fois, aucune autre. */
const HEADER_KEYS = ['Source', 'Titre', 'Auteur', 'Date', 'Langue', 'URL', 'Rubrique', 'Complet'] as const;
type HeaderKey = (typeof HEADER_KEYS)[number];

export type ArticleHeader = {
  source: string;
  title: string;
  author: string;
  date: string;
  lang: 'fr' | 'en' | 'es';
  /** URL d'origine (https), ou le canal sans URL : `europresse`, `e-sidoc`, `cafeyn`. */
  url: string;
  rubric: RubricLabel;
  complete: boolean;
};

export type ParsedText = { ok: true; header: ArticleHeader; body: string } | { ok: false; reason: string };

/** Sujet d'un message : date du brief, et `bilan` pour le message récapitulatif ; null si la forme n'est pas celle du format. */
export function parseSubject(subject: string): { date: string; bilan: boolean } | null {
  const m = /^\[DB-article\] (\d{4}-\d{2}-\d{2}) · (.+)$/.exec(subject.trim());
  if (!m || !IsoDateSchema.safeParse(m[1]).success) return null;
  if (m[2].trim().toLowerCase() === 'bilan') return { date: m[1], bilan: true };
  const parts = m[2].split(' · ');
  if (parts.length < 2 || parts.some((p) => p.trim() === '')) return null;
  return { date: m[1], bilan: false };
}

/**
 * Corps texte d'un message : lignes vides de tête, en-tête `Clé: valeur` (les huit clés du format,
 * chacune une fois), une ligne `---`, puis le texte. Les fins de ligne CRLF sont ramenées à LF et les
 * lignes vides autour du texte retirées ; le texte n'est jamais retouché autrement.
 */
export function parseArticleText(raw: string): ParsedText {
  const fail = (reason: string): ParsedText => ({ ok: false, reason });
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && lines[i].trim() === '') i++;
  const values = new Map<HeaderKey, string>();
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '---') break;
    const kv = /^([A-Za-zÀ-ÿ]+):[ \t]*(.*?)\s*$/.exec(line);
    if (!kv) return fail(`ligne d’en-tête illisible : « ${line.slice(0, 60)} »`);
    const key = kv[1] as HeaderKey;
    if (!HEADER_KEYS.includes(key)) return fail(`clé inconnue : ${kv[1]}`);
    if (values.has(key)) return fail(`clé en double : ${key}`);
    values.set(key, kv[2]);
  }
  if (i >= lines.length) return fail('séparateur --- absent');
  const missing = HEADER_KEYS.filter((k) => !values.get(k));
  if (missing.length) return fail(`clé absente ou vide : ${missing.join(', ')}`);
  const v = (k: HeaderKey) => values.get(k)!;

  if (!IsoDateSchema.safeParse(v('Date')).success) return fail(`Date « ${v('Date')} » (AAAA-MM-JJ attendu)`);
  const lang = v('Langue').toLowerCase();
  if (lang !== 'fr' && lang !== 'en' && lang !== 'es') return fail(`Langue « ${v('Langue')} » (fr, en ou es)`);
  const rubric = v('Rubrique').toLowerCase();
  if (!(rubric in RUBRICS)) return fail(`Rubrique « ${v('Rubrique')} » hors liste`);
  const complete = v('Complet').toLowerCase();
  if (complete !== 'oui' && complete !== 'non') return fail(`Complet « ${v('Complet')} » (oui ou non)`);
  const url = v('URL');
  const urlChannel = channelWord(url);
  if (!urlChannel) {
    if (!/^https:\/\//i.test(url) || tryNormalizeUrl(url) === null) return fail(`URL « ${url.slice(0, 80)} » (https://…, europresse, e-sidoc ou cafeyn)`);
  }

  const bodyLines = lines.slice(i + 1);
  while (bodyLines.length && bodyLines[0].trim() === '') bodyLines.shift();
  while (bodyLines.length && bodyLines[bodyLines.length - 1].trim() === '') bodyLines.pop();
  if (bodyLines.length === 0) return fail('texte vide');
  return {
    ok: true,
    header: {
      source: v('Source'),
      title: v('Titre'),
      author: v('Auteur'),
      date: v('Date'),
      lang,
      url: urlChannel ?? url,
      rubric: rubric as RubricLabel,
      complete: complete === 'oui',
    },
    body: bodyLines.join('\n'),
  };
}

/** Lignes repliées par un client mail (Gmail en texte brut coupe vers 76-78 caractères) : bornes de longueur. */
export const WRAP_MIN = 50;
export const WRAP_MAX = 80;
const BLOCK_START = /^(?:[-*•>#]|\d+[.)]\s)/;

/**
 * Recolle les lignes qu'un client mail a repliées : une ligne de 50 à 80 caractères suivie, sans ligne vide,
 * d'une ligne qui ne commence pas un nouvel élément (`-`, `*`, `•`, `>`, `#`, `1.`) est jointe à celle-ci
 * par une espace. Une ligne plus longue, plus courte, ou suivie d'une ligne vide n'est jamais touchée : une
 * citation et son orateur restent dans le même paragraphe (R5), deux paragraphes ne fusionnent jamais.
 */
export function unwrapMailLines(text: string): string {
  const out: string[] = [];
  let wrapping = false;
  for (const line of text.split('\n')) {
    const prev = out.length ? out[out.length - 1] : undefined;
    if (wrapping && prev !== undefined && line.trim() !== '' && !BLOCK_START.test(line.trim())) {
      out[out.length - 1] = prev.trimEnd() + ' ' + line.trim();
    } else {
      out.push(line);
    }
    // La ligne courante (éventuellement recollée) : seul son dernier segment compte pour la longueur.
    const len = line.trimEnd().length;
    wrapping = line.trim() !== '' && len >= WRAP_MIN && len <= WRAP_MAX;
  }
  return out.join('\n');
}

/** Adresse d'un en-tête From (« Nom <a@b.fr> » ou « a@b.fr »), en minuscules ; null si illisible ou à plus d'un `@`. */
export function senderAddress(from: string): string | null {
  const m = /<([^<>\s]+)>\s*$/.exec(from) ?? /^\s*([^<>\s"]+)\s*$/.exec(from);
  if (!m || m[1].split('@').length !== 2) return null;
  return m[1].toLowerCase();
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[’‘ʼ`´]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/**
 * Média d'une Source : nom sans « (via <canal>) », cherché parmi les noms de la liste blanche,
 * leurs domaines, puis les alias de articles.json ; identité normalisée (domaine canonique, nom affiché).
 */
export function resolveOutlet(source: string, wl: Whitelist, aliases: Record<string, string>): OutletIdentity | null {
  const name = fold(outletNameOf(source));
  if (!name) return null;
  const entry = wl.domains.find((e) => (e.outlet !== undefined && fold(e.outlet) === name) || e.domain === name);
  const alias = Object.entries(aliases).find(([k]) => fold(k) === name)?.[1];
  const domain = entry?.domain ?? alias;
  if (!domain) return null;
  const id = outletOf(wl, `https://${domain}/`);
  return id.known ? id : null;
}
