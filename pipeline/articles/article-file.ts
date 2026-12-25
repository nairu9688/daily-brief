/**
 * Fichier `out/<date>/articles/<nnn>-<média>.md` écrit par brief:articles et lu par brief:verify :
 * un en-tête `---` dont chaque ligne est `clé: <valeur JSON>` (une valeur ne peut donc ni couper une
 * ligne ni fermer l'en-tête), une ligne vide, puis la fiche mot pour mot.
 */
export type ArticleFile = {
  /** Identifiant du message Gmail. */
  article: string;
  /** Champ « Source » du message, tel quel (« Les Échos (via Europresse) »). */
  source: string;
  /** Clé du média : domaine canonique de la liste blanche (lesechos.fr), ou domaine de l'URL d'origine pour un média hors liste. */
  outlet: string;
  /** Nom affiché du média : celui de la liste blanche (« Les Échos »), ou celui de la Source pour un média hors liste. */
  outletName: string;
  /** Vrai si le média est dans la liste blanche. */
  listed: boolean;
  title: string;
  author: string;
  /** Date de l'article, AAAA-MM-JJ. */
  date: string;
  lang: 'fr' | 'en' | 'es';
  /** Édition à laquelle la fiche sert (R2) : langue, et média espagnol pour ES. */
  edition: 'fr' | 'en' | 'es';
  /** URL à citer : celle du journal, ou l'URL stable `https://<domaine>/?<europresse|esidoc|cafeyn>=<id>`. */
  url: string;
  /** Champ « URL » du message : l'URL d'origine, ou le canal (`europresse`, `e-sidoc`, `cafeyn`). */
  originalUrl: string;
  /** Canal de lecture : `direct` (site du journal), `europresse`, `e-sidoc` ou `cafeyn`. */
  via: 'direct' | 'europresse' | 'e-sidoc' | 'cafeyn';
  /** Rubrique telle qu'écrite par l'agent (« économie »). */
  rubric: string;
  /** Clé de la rubrique dans le schéma (eco). */
  rubricKey: string;
  /** « Complet: oui » : fiche faite d'après l'article entier, comptée comme lue (R1). */
  complete: boolean;
};

export type ParsedArticleFile = ArticleFile & { body: string };

const KEYS: (keyof ArticleFile)[] = ['article', 'source', 'outlet', 'outletName', 'listed', 'title', 'author', 'date', 'lang', 'edition', 'url', 'originalUrl', 'via', 'rubric', 'rubricKey', 'complete'];
const BOOLEAN_KEYS = new Set<keyof ArticleFile>(['listed', 'complete']);
const LANGS = ['fr', 'en', 'es'];
const VIAS = ['direct', 'europresse', 'e-sidoc', 'cafeyn'];

export function formatArticleFile(a: ArticleFile, body: string): string {
  const lines = KEYS.map((k) => `${k}: ${JSON.stringify(a[k])}`);
  return `---\n${lines.join('\n')}\n---\n\n${body}\n`;
}

const FRONT_MATTER = /^---\n([\s\S]*?)\n---\n\n/;

/** Relit un fichier écrit par formatArticleFile ; null si l'en-tête n'a pas exactement la forme attendue. */
export function parseArticleFile(md: string): ParsedArticleFile | null {
  const m = FRONT_MATTER.exec(md);
  if (!m) return null;
  const out: Record<string, unknown> = {};
  for (const line of m[1].split('\n')) {
    const kv = /^([A-Za-z]+): (.+)$/.exec(line);
    if (!kv || !(KEYS as string[]).includes(kv[1]) || kv[1] in out) return null;
    let value: unknown;
    try {
      value = JSON.parse(kv[2]);
    } catch {
      return null;
    }
    if (BOOLEAN_KEYS.has(kv[1] as keyof ArticleFile) ? typeof value !== 'boolean' : typeof value !== 'string') return null;
    out[kv[1]] = value;
  }
  if (KEYS.some((k) => !(k in out))) return null;
  if (!LANGS.includes(out.lang as string) || !LANGS.includes(out.edition as string) || !VIAS.includes(out.via as string)) return null;
  const body = md.slice(m[0].length).replace(/\n$/, '');
  return { ...(out as ArticleFile), body };
}
