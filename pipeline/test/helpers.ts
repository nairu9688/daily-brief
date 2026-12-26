import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Brief, Edition, Lang } from '@daily-brief/schema';

export const repoPath = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));

export const WHITELIST_PATH = repoPath('pipeline/config/whitelist.json');
export const PROGRAMME_PATH = repoPath('pipeline/editorial/programme-ect.md');

export function fixtureBrief(): Brief {
  return JSON.parse(readFileSync(repoPath('fixtures/brief-2026-11-06.json'), 'utf8'));
}

export function fixtureEdition(lang: Lang): Edition {
  return structuredClone(fixtureBrief().editions.find((e) => e.lang === lang)!);
}

export function sourceText(file: string): string {
  return readFileSync(repoPath(`fixtures/sources/${file}`), 'utf8');
}

/** Articles `{ url, text }` construits à partir de fixtures/sources/index.json. */
export function fixtureArticles(): { url: string; text: string }[] {
  const index: { url: string; file: string }[] = JSON.parse(readFileSync(repoPath('fixtures/sources/index.json'), 'utf8'));
  return index.map((e) => ({ url: e.url, text: sourceText(e.file) }));
}

/** Article de `raw.json` (forme écrite par brief:collect). */
export type FixtureRawArticle = {
  id: string;
  url: string;
  outlet: string;
  title: string;
  description: null;
  lang: string;
  publishedAt: null;
  origin: 'rss';
  text: string | null;
};

/**
 * `raw.json` de la fixture du 06/11/2026 : chaque source citée par ses trois éditions (sujets et brèves), avec
 * son titre, comme si brief:collect l'avait ramassée ; le texte vient de fixtures/sources quand il existe, sinon
 * `null` (« titre + lien »). R1 exige qu'une source vienne de la collecte, d'une fiche ou d'une newsletter du jour.
 */
export function fixtureRawArticles(): FixtureRawArticle[] {
  const norm = (u: string) => {
    const x = new URL(u);
    x.hash = '';
    return x.toString();
  };
  const texts = new Map(fixtureArticles().map((a) => [norm(a.url), a.text]));
  const out = new Map<string, FixtureRawArticle>();
  for (const e of fixtureBrief().editions) {
    for (const s of e.sections) {
      for (const src of [...s.stories.flatMap((st) => st.sources), ...s.briefs]) {
        const key = norm(src.url);
        if (out.has(key)) continue;
        out.set(key, { id: `f${out.size}`, url: src.url, outlet: src.outlet, title: src.title, description: null, lang: src.lang, publishedAt: null, origin: 'rss', text: texts.get(key) ?? null });
      }
    }
  }
  for (const a of fixtureArticles()) {
    if (!out.has(norm(a.url))) out.set(norm(a.url), { id: `f${out.size}`, url: a.url, outlet: new URL(a.url).hostname, title: 'Article', description: null, lang: a.url.includes('pbs.org') ? 'en' : 'fr', publishedAt: null, origin: 'rss', text: a.text });
  }
  return [...out.values()];
}

/** `raw.json` complet de la fixture, prêt à écrire dans `out/<date>/`. */
export function fixtureRawJson(date = '2026-11-06', extra: FixtureRawArticle[] = []): string {
  return JSON.stringify({ date, collectedAt: `${date}T04:20:00Z`, articles: [...fixtureRawArticles(), ...extra], errors: [] });
}
