import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Edition, SourceRef } from '@daily-brief/schema';
import { canReadFull, lookupDomain, loadWhitelist } from '../../lib/whitelist';
import { parseProgrammeSubjects } from '../../verify/prepa';
import { buildSourceTexts, type SubscriberArticle } from '../../verify/sources';
import { verifyEdition, type VerifyContext } from '../../verify/verify-edition';
import { fixtureEdition, fixtureRawArticles, PROGRAMME_PATH, WHITELIST_PATH, type FixtureRawArticle } from '../helpers';

/**
 * R1, provenance des URL (répétition abonnés du 27/12/2026) : une URL inventée sur un domaine `full` gardait
 * `readFull: true`. Une source doit venir de raw.json (même normalisation que la collecte), d'une fiche abonnée
 * du jour ou d'un lien de newsletter compté par inNewsletter.
 */
const wl = loadWhitelist(WHITELIST_PATH);
const prepaSubjects = parseProgrammeSubjects(readFileSync(PROGRAMME_PATH, 'utf8'));

const raw = (url: string, title: string, text: string | null = 'Texte intégral de l’article, assez long pour être lu.'): FixtureRawArticle => ({
  id: url, url, outlet: 'X', title, description: null, lang: 'fr', publishedAt: null, origin: 'rss', text,
});

function ctxWith(opts: { extra?: FixtureRawArticle[]; newsletters?: string[]; subscriber?: SubscriberArticle[] } = {}): VerifyContext {
  return {
    texts: buildSourceTexts([...fixtureRawArticles(), ...(opts.extra ?? [])], opts.newsletters ?? [], { whitelist: wl }, opts.subscriber ?? []),
    whitelist: wl,
    prepaSubjects,
    openThreads: [],
  };
}

const allSources = (e: Edition) => e.sections.flatMap((s) => [...s.stories.flatMap((st) => st.sources), ...s.briefs]);
const story = (e: Edition, id: string) => e.sections.flatMap((s) => s.stories).find((s) => s.id === id);

/** Édition FR dont le sujet fr-1 porte en plus la source `src`. */
function frWith(src: SourceRef): Edition {
  const e = fixtureEdition('fr');
  e.sections.flatMap((s) => s.stories).find((s) => s.id === '2026-11-06-fr-1')!.sources.push(src);
  return e;
}

const INVENTED = 'https://www.franceinfo.fr/politique/article-invente-de-toutes-pieces_7777777.html';

describe('R1 : provenance des URL de sources', () => {
  it('la fixture passe telle quelle quand raw.json porte ses sources (aucune erreur R1)', () => {
    const r = verifyEdition(fixtureEdition('fr'), ctxWith());
    expect(r.issues.filter((i) => i.rule === 'R1')).toEqual([]);
    expect(r.issues.filter((i) => i.level === 'error')).toEqual([]);
  });

  it('URL inventée sur un domaine full : source retirée, erreur R1, le sujet garde ses autres sources', () => {
    expect(canReadFull(wl, INVENTED)).toBe(true);
    const r = verifyEdition(frWith({ outlet: 'franceinfo', title: 'Un article qui n’existe pas', url: INVENTED, lang: 'fr', readFull: true }), ctxWith());
    expect(allSources(r.edition!).some((s) => s.url === INVENTED)).toBe(false);
    expect(story(r.edition!, '2026-11-06-fr-1')!.sources.length).toBeGreaterThan(0);
    expect(r.issues).toContainEqual(expect.objectContaining({ rule: 'R1', level: 'error', storyId: '2026-11-06-fr-1', message: expect.stringContaining(INVENTED) }));
  });

  it('URL inventée dans les brèves, ou sur un domaine hors liste : retirée, erreur R1', () => {
    const e = fixtureEdition('fr');
    e.sections[0].briefs.push({ outlet: 'franceinfo', title: 'Brève inventée', url: INVENTED, lang: 'fr', readFull: false });
    e.sections[0].briefs.push({ outlet: 'Blog', title: 'Billet', url: 'https://blog-inconnu.example/billet', lang: 'fr', readFull: false });
    const r = verifyEdition(e, ctxWith());
    expect(allSources(r.edition!).map((s) => s.url)).not.toEqual(expect.arrayContaining([INVENTED]));
    expect(allSources(r.edition!).some((s) => s.url.includes('blog-inconnu'))).toBe(false);
    expect(r.issues.filter((i) => i.rule === 'R1' && i.level === 'error')).toHaveLength(2);
  });

  it('URL de raw.json avec paramètres de suivi, www. et / final : reconnue dans les deux sens (normalisation de la collecte)', () => {
    const collected = 'https://www.franceinfo.fr/politique/le-budget-adopte_123.html?utm_source=rss&xtor=RSS-1';
    const cited = 'https://franceinfo.fr/politique/le-budget-adopte_123.html/?utm_medium=feed#haut';
    const r = verifyEdition(frWith({ outlet: 'franceinfo', title: 'Le budget adopté', url: cited, lang: 'fr', readFull: true }), ctxWith({ extra: [raw(collected, 'Le budget adopté')] }));
    expect(allSources(r.edition!).find((s) => s.url === cited)).toMatchObject({ readFull: true });
    expect(r.issues.filter((i) => i.rule === 'R1')).toEqual([]);
  });

  it('pseudo-URL de fiche abonnée du jour : gardée, lue si la fiche est complète, « titre + lien » sinon', () => {
    const pseudo = 'https://lesechos.fr/?europresse=3f2a9c0d41b7';
    const e = frWith({ outlet: 'Les Échos (via Europresse)', title: 'La BCE baisse ses taux', url: pseudo, lang: 'fr', readFull: true });
    const full = verifyEdition(e, ctxWith({ subscriber: [{ url: pseudo, text: 'Texte.', complete: true }] }));
    expect(allSources(full.edition!).find((s) => s.url === pseudo)).toMatchObject({ readFull: true });
    expect(full.issues.filter((i) => i.rule === 'R1')).toEqual([]);
    const partial = verifyEdition(e, ctxWith({ subscriber: [{ url: pseudo, text: 'Texte.', complete: false }] }));
    expect(allSources(partial.edition!).find((s) => s.url === pseudo)).toMatchObject({ readFull: false });
    expect(partial.issues.filter((i) => i.level === 'error')).toEqual([]);
    // Sans fiche du jour : la pseudo-URL n'existe nulle part, elle est retirée.
    const none = verifyEdition(e, ctxWith());
    expect(allSources(none.edition!).some((s) => s.url === pseudo)).toBe(false);
    expect(none.issues).toContainEqual(expect.objectContaining({ rule: 'R1', level: 'error' }));
  });

  it('lien de newsletter compté par inNewsletter : gardé et lu, même sur un domaine meta', () => {
    const url = 'https://www.lemonde.fr/politique/article/2026/11/06/budget_1.html';
    const nl = `---\nnewsletter: lemonde\ndomain: lemonde.fr\n---\n\nLe Sénat examine le budget.\n\n[Lire](${url})`;
    const r = verifyEdition(frWith({ outlet: 'Le Monde', title: 'Le Sénat examine le budget', url, lang: 'fr', readFull: true }), ctxWith({ newsletters: [nl] }));
    expect(allSources(r.edition!).find((s) => s.url === url)).toMatchObject({ readFull: true });
    expect(r.issues.filter((i) => i.rule === 'R1')).toEqual([]);
  });

  it('URL absente mais titre identique à un article collecté du même média : lien de la collecte, en « titre + lien » (corrigé, pas d’erreur)', () => {
    const collected = 'https://www.franceinfo.fr/politique/greve-des-controleurs_9.html';
    const cited = 'https://www.franceinfo.fr/politique/greve-controleurs-aeriens_9.html';
    const e = frWith({ outlet: 'franceinfo', title: 'Grève des contrôleurs : les vols annulés.', url: cited, lang: 'fr', readFull: true });
    const r = verifyEdition(e, ctxWith({ extra: [raw(collected, 'Grève des contrôleurs : les vols annulés')] }));
    const src = allSources(r.edition!).find((s) => s.title.startsWith('Grève des contrôleurs'));
    expect(src).toMatchObject({ url: collected, readFull: false });
    expect(r.issues).toContainEqual(expect.objectContaining({ rule: 'R1', level: 'fixed', storyId: '2026-11-06-fr-1' }));
    expect(r.issues.filter((i) => i.level === 'error')).toEqual([]);
    // Même titre chez un autre média : ne compte pas.
    const other = verifyEdition(e, ctxWith({ extra: [raw('https://www.20minutes.fr/politique/greve_9', 'Grève des contrôleurs : les vols annulés')] }));
    expect(allSources(other.edition!).some((s) => s.title.startsWith('Grève des contrôleurs'))).toBe(false);
    expect(other.issues).toContainEqual(expect.objectContaining({ rule: 'R1', level: 'error' }));
  });

  it('sujet dont toutes les sources sont inventées : retiré ; sujet sans plus aucune source lue : rétrogradé en brève (R4)', () => {
    const e = fixtureEdition('fr');
    const eco = e.sections.find((s) => s.key === 'eco')!;
    const id = eco.stories[0].id;
    eco.stories[0].sources = [{ outlet: 'franceinfo', title: 'Inventé', url: INVENTED, lang: 'fr', readFull: true }];
    const gone = verifyEdition(e, ctxWith());
    expect(story(gone.edition!, id)).toBeUndefined();
    expect(gone.edition!.sections.flatMap((s) => s.briefs).some((b) => b.url === INVENTED)).toBe(false);

    const meta = 'https://www.lemonde.fr/economie/article/2026/11/06/x.html';
    eco.stories[0].sources.push({ outlet: 'Le Monde', title: 'Titre Le Monde', url: meta, lang: 'fr', readFull: true });
    expect(lookupDomain(wl, meta)?.status).toBe('meta');
    const demoted = verifyEdition(e, ctxWith({ extra: [raw(meta, 'Titre Le Monde', null)] }));
    expect(story(demoted.edition!, id)).toBeUndefined();
    expect(demoted.edition!.sections.find((s) => s.key === 'eco')!.briefs).toContainEqual(expect.objectContaining({ url: meta, readFull: false }));
    expect(demoted.issues).toContainEqual(expect.objectContaining({ rule: 'R4', storyId: id }));
  });

  it('une citation ou des chiffres pris sur une URL inventée tombent avec elle', () => {
    const e = fixtureEdition('fr');
    const fr1 = story(e, '2026-11-06-fr-1')!;
    fr1.sources.push({ outlet: 'franceinfo', title: 'Inventé', url: INVENTED, lang: 'fr', readFull: true });
    fr1.quote = { ...fr1.quote!, sourceUrl: INVENTED };
    const r = verifyEdition(e, ctxWith());
    expect(story(r.edition!, '2026-11-06-fr-1')!.quote).toBeNull();
  });

  it('est idempotent après correction', () => {
    const e = frWith({ outlet: 'franceinfo', title: 'Grève des contrôleurs', url: 'https://www.franceinfo.fr/x_1.html', lang: 'fr', readFull: true });
    e.sections[0].briefs.push({ outlet: 'franceinfo', title: 'Brève inventée', url: INVENTED, lang: 'fr', readFull: false });
    const ctx = ctxWith({ extra: [raw('https://www.franceinfo.fr/y_1.html', 'Grève des contrôleurs')] });
    const first = verifyEdition(e, ctx);
    const second = verifyEdition(first.edition, ctx);
    expect(second.issues.filter((i) => i.level !== 'warning')).toEqual([]);
  });
});
