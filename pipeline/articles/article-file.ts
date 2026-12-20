/**
 * Fichier `out/<date>/articles/<nn>-<média>.md` écrit par brief:articles et lu par brief:verify :
 * un en-tête `---` dont chaque ligne est `clé: <valeur JSON>` (une valeur ne peut donc ni couper une
 * ligne ni fermer l'en-tête), une ligne vide, puis le texte de l'article mot pour mot.
 */
export type ArticleFile = {
  /** Identifiant du message Gmail. */
  article: string;
  /** Champ « Source » du message, tel quel (« Les Échos (via Europresse) »). */
  source: string;
  /** Clé du média : domaine canonique de la liste blanche (lesechos.fr). */
  outlet: string;
  /** Nom affiché du média (liste blanche) : « Les Échos ». */
  outletName: string;
  title: string;
  author: string;
  /** Date de l'article, AAAA-MM-JJ. */
  date: string;
  lang: 'fr' | 'en' | 'es';
  /** URL à citer : celle du journal, ou l'URL stable `https://<domaine>/?europresse=<id>`. */
  url: string;
  /** Champ « URL » du message : l'URL d'origine ou `europresse`. */
  originalUrl: string;
  europresse: boolean;
  rubric: string;
  /** « Complet: oui » : texte intégral, compté comme lu (R1). */
  complete: boolean;
};

export type ParsedArticleFile = ArticleFile & { body: string };

const KEYS: (keyof ArticleFile)[] = ['article', 'source', 'outlet', 'outletName', 'title', 'author', 'date', 'lang', 'url', 'originalUrl', 'europresse', 'rubric', 'complete'];
const BOOLEAN_KEYS = new Set<keyof ArticleFile>(['europresse', 'complete']);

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
  if (!['fr', 'en', 'es'].includes(out.lang as string)) return null;
  const body = md.slice(m[0].length).replace(/\n$/, '');
  return { ...(out as ArticleFile), body };
}
