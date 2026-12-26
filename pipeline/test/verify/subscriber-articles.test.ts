import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatArticleFile, type ArticleFile } from '../../articles/article-file';
import { canReadFull, loadWhitelist } from '../../lib/whitelist';
import { buildSourceTexts, loadSubscriberArticles } from '../../verify/sources';
import { verifyEdition } from '../../verify/verify-edition';
import { fixtureEdition, fixtureRawArticles, WHITELIST_PATH } from '../helpers';

const wl = loadWhitelist(WHITELIST_PATH);
const URL_LM = 'https://www.lemonde.fr/politique/article/2026/11/05/budget_1.html';
const BASE: ArticleFile = {
  article: 'm1',
  source: 'Le Monde',
  outlet: 'lemonde.fr',
  outletName: 'Le Monde',
  listed: true,
  title: 'Le Sénat adopte le budget',
  author: 'non indiqué',
  date: '2026-11-05',
  lang: 'fr',
  edition: 'fr',
  url: URL_LM,
  originalUrl: URL_LM,
  via: 'direct',
  rubric: 'politique',
  rubricKey: 'pol',
  complete: true,
};

function dayWith(files: Record<string, string>): string {
  const day = mkdtempSync(join(tmpdir(), 'abonnes-'));
  mkdirSync(join(day, 'articles'));
  for (const [f, t] of Object.entries(files)) writeFileSync(join(day, 'articles', f), t);
  return day;
}

describe('articles abonnés dans brief:verify (R1)', () => {
  it('relit un article complet (média hors liste compris, s’il est annoncé comme tel) ; refuse un en-tête forgé, http, une URL d’un autre média que sa clé ; ignore index.md', () => {
    const day = dayWith({
      '01-ok.md': formatArticleFile(BASE, 'Texte.'),
      '02-forge.md': `---\noutlet: "lemonde.fr"\nurl: "${URL_LM}"\n---\n\nTexte.`,
      '03-hors-liste.md': formatArticleFile({ ...BASE, url: 'https://evil.example/a', outlet: 'evil.example' }, 'Texte.'),
      '04-http.md': formatArticleFile({ ...BASE, url: 'http://www.lemonde.fr/a' }, 'Texte.'),
      '05-autre-media.md': formatArticleFile({ ...BASE, url: 'https://www.lefigaro.fr/a' }, 'Texte.'),
      '06-hors-liste-annonce.md': formatArticleFile({ ...BASE, url: 'https://www.lecourrierdelatlas.com/a', outlet: 'lecourrierdelatlas.com', outletName: "Le Courrier de l'Atlas", listed: false }, 'Texte.'),
      '07-liste-annonce-hors.md': formatArticleFile({ ...BASE, listed: false }, 'Texte.'),
      'index.md': '# Fiches abonnés : index\n\n- FR · pol · Le Monde · Le Sénat adopte le budget · 01-ok.md\n',
      'notes.txt': 'ignoré',
    });
    const r = loadSubscriberArticles(day, wl);
    expect(r.articles.map((a) => a.url)).toEqual(['https://lemonde.fr/politique/article/2026/11/05/budget_1.html', 'https://lecourrierdelatlas.com/a']);
    expect(r.rejected).toEqual(['02-forge.md', '03-hors-liste.md', '04-http.md', '05-autre-media.md', '07-liste-annonce-hors.md']);
  });

  it('lemonde.fr reste « meta » : seul un article complet du jour le fait lire ; « Complet: non » reste « titre + lien »', () => {
    expect(canReadFull(wl, URL_LM)).toBe(false);
    const ed = fixtureEdition('fr');
    ed.sections[0].stories[0].sources.push({ outlet: 'Le Monde', title: 'Le Sénat adopte le budget', url: URL_LM, lang: 'fr', readFull: true });
    const ctx = (complete: boolean) => ({
      texts: buildSourceTexts(fixtureRawArticles(), [], {}, [{ url: URL_LM, text: 'Texte.', complete }]),
      whitelist: wl,
      prepaSubjects: new Map(),
      openThreads: [],
    });
    const lemonde = (r: ReturnType<typeof verifyEdition>) => r.edition!.sections[0].stories[0].sources.find((s) => s.url === URL_LM);
    expect(lemonde(verifyEdition(ed, ctx(true)))).toMatchObject({ readFull: true });
    const non = verifyEdition(ed, ctx(false));
    expect(lemonde(non)).toMatchObject({ readFull: false });
    expect(non.issues.map((i) => i.message)).toContain('Le Monde : domaine hors liste blanche, passé en « titre + lien »');
  });

  it('URL stable Europresse : lue seulement si un article complet du jour la porte', () => {
    const pseudo = 'https://lesechos.fr/?europresse=3f2a9c0d41b7';
    const ed = fixtureEdition('fr');
    ed.sections[0].stories[0].sources.push({ outlet: 'Les Échos (via Europresse)', title: 'La BCE baisse ses taux', url: pseudo, lang: 'fr', readFull: true });
    const run = (subscriber: { url: string; text: string; complete: boolean }[]) =>
      verifyEdition(ed, { texts: buildSourceTexts(fixtureRawArticles(), [], {}, subscriber), whitelist: wl, prepaSubjects: new Map(), openThreads: [] }).edition!.sections[0].stories[0].sources.find((s) => s.url === pseudo);
    // Sans fiche du jour pour cette URL : elle n'existe nulle part, la source est retirée (R1, provenance).
    expect(run([])).toBeUndefined();
    expect(run([{ url: 'https://lesechos.fr/?europresse=000000000000', text: 'Autre.', complete: true }])).toBeUndefined();
    expect(run([{ url: pseudo, text: 'Texte.', complete: true }])).toMatchObject({ readFull: true, outlet: 'Les Échos (via Europresse)' });
  });

  it('URL stable de portail (média hors liste) : un média par slug (R3) ; R2 ES par la langue seulement avec une fiche du jour ; jamais lue hors du canal (R1)', async () => {
    const { outletOf } = await import('../../lib/whitelist');
    const { portalMediaOf } = await import('../../lib/portal');
    const pseudo = 'https://www.europresse.com/?doc=0123456789ab&media=revista-lejana';
    const other = 'https://www.europresse.com/?doc=0123456789ab&media=otra-revista';
    expect(outletOf(wl, pseudo)).toEqual({ key: 'revista-lejana', name: 'revista-lejana', known: false });
    expect(outletOf(wl, other).key).toBe('otra-revista');
    // Le portail lui-même n'est jamais un média de la liste blanche, ni lisible.
    for (const h of ['europresse.com', 'esidoc.fr', 'cafeyn.co']) expect(wl.domains.some((d) => d.domain === h || h.endsWith(`.${d.domain}`)), h).toBe(false);
    expect(canReadFull(wl, pseudo)).toBe(false);
    expect(portalMediaOf('https://www.europresse.com/Document/View?doc=0123456789ab&media=x')).toBeNull();
    expect(portalMediaOf('https://evil.example/?doc=0123456789ab&media=x')).toBeNull();

    const ed = fixtureEdition('es');
    ed.sections[0].stories[0].sources.push({ outlet: 'Revista Lejana', title: 'El reportaje', url: pseudo, lang: 'es', readFull: true });
    const run = (subscriber: { url: string; text: string; complete: boolean }[]) => {
      const r = verifyEdition(ed, { texts: buildSourceTexts(fixtureRawArticles(), [], {}, subscriber), whitelist: wl, prepaSubjects: new Map(), openThreads: [] });
      return { src: r.edition?.sections[0].stories[0].sources.find((s) => s.url === pseudo), issues: r.issues.map((i) => i.message) };
    };
    // Sans fiche du jour : retirée de l'édition ES (R2), et jamais lue.
    const none = run([]);
    expect(none.src).toBeUndefined();
    expect(none.issues.join('\n')).toMatch(/Revista Lejana : URL de portail sans fiche abonnée du jour/);
    // Fiche complète du jour : gardée en ES et lue en entier ; fiche incomplète : gardée en « titre + lien ».
    expect(run([{ url: pseudo, text: 'Texto.', complete: true }]).src).toMatchObject({ readFull: true, outlet: 'Revista Lejana' });
    expect(run([{ url: pseudo, text: 'Texto.', complete: false }]).src).toMatchObject({ readFull: false });
    // Citée dans l'édition FR : R2 l'accepterait (FR accepte toute source), mais sans fiche du jour l'URL n'existe nulle part (R1, erreur).
    const fr = fixtureEdition('fr');
    fr.sections[0].stories[0].sources.push({ outlet: 'Revista Lejana', title: 'El reportaje', url: pseudo, lang: 'es', readFull: true });
    const frRun = verifyEdition(fr, { texts: buildSourceTexts(fixtureRawArticles(), [], {}, []), whitelist: wl, prepaSubjects: new Map(), openThreads: [] });
    expect(frRun.edition!.sections[0].stories[0].sources.find((s) => s.url === pseudo)).toBeUndefined();
    expect(frRun.issues).toContainEqual(expect.objectContaining({ rule: 'R1', level: 'error' }));
  });
});
