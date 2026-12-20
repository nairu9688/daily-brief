import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RawArticle } from '@daily-brief/schema';
import { EXA_SEARCH } from '../../collect/exa';
import { parseFeed } from '../../collect/feed-parse';
import { collectGoogleNewsItems, GOOGLE_NEWS_RSS, googleNewsFeeds, googleNewsQuery, resolveGoogleNews, stripPublisher } from '../../collect/googlenews';
import { emptyRun, type Candidate } from '../../collect/types';
import { repoPath } from '../helpers';
import { NOW_DEC, testContext } from './source-context';
import { fakeHttp, type Reply } from './fake-http';

/** Capture réelle (20/12/2026) de news.google.com/rss/search?q=gouvernement+when:1d&hl=fr&gl=FR&ceid=FR:fr, réduite à 11 articles. */
const GN = readFileSync(repoPath('fixtures/api/googlenews-search-fr.xml'), 'utf8');
const EMPTY = '<?xml version="1.0"?><rss version="2.0"><channel><title>vide</title></channel></rss>';
const KEY = 'exa-SECRET-456';

const gnRoute = (url: string): Reply => ({ body: url.includes('hl=fr') ? GN : EMPTY, type: 'application/xml; charset=utf-8' });

function candidate(url: string, title: string, lang = 'fr'): Candidate {
  const article: RawArticle = { id: url, url, outlet: 'x', title, description: null, lang, publishedAt: '2026-12-19T20:00:00.000Z', origin: 'rss', text: null };
  return { article };
}

describe('Google News : flux', () => {
  it('lit <source url> : l’éditeur de chaque article repris', () => {
    const items = parseFeed(GN);
    expect(items).toHaveLength(11);
    expect(items[4].link).toMatch(/^https:\/\/news\.google\.com\/rss\/articles\/CBMi/);
    expect(items[4].source).toEqual({ url: 'https://www.rfi.fr', name: 'RFI' });
    expect(stripPublisher(items[4].title, items[4].source!.name)).toBe("Israël: violents heurts à Tel-Aviv lors d'une manifestation pro-Netanyahu contre le gouvernement Eisenkot");
    expect(stripPublisher('Titre sans suffixe', 'RFI')).toBe('Titre sans suffixe');
  });

  it('40 flux : une et 9 rubriques pour FR, EN-US, EN-GB et ES, en alternance ; recherche sur les mots-clés de rubriques.json', () => {
    const ctx = testContext(fakeHttp({}).fetch, undefined, NOW_DEC);
    const feeds = googleNewsFeeds(ctx.config.googlenews, ctx.rubriques, 24);
    expect(feeds).toHaveLength(40);
    expect(feeds.slice(0, 4).map((f) => f.label)).toEqual(['fr-FR une', 'en-US une', 'en-GB une', 'es-ES une']);
    expect(feeds[0].url).toBe(`${GOOGLE_NEWS_RSS}?hl=fr&gl=FR&ceid=FR%3Afr`);
    const pol = new URL(feeds.find((f) => f.label === 'es-ES pol')!.url);
    expect(pol.pathname).toBe('/rss/search');
    expect(Object.fromEntries(pol.searchParams)).toEqual({ q: 'Gobierno OR Congreso OR Moncloa OR elecciones OR partido OR sociedad OR Cortes when:1d', hl: 'es', gl: 'ES', ceid: 'ES:es' });
    expect(googleNewsQuery(['Assemblée nationale', 'Sénat'], 48)).toBe('"Assemblée nationale" OR Sénat when:2d');
    const topics = googleNewsFeeds({ ...ctx.config.googlenews, topics: { ...ctx.config.googlenews.topics, spo: 'SPORTS' } }, ctx.rubriques, 24);
    expect(topics.find((f) => f.label === 'en-GB spo')!.url).toBe(`${GOOGLE_NEWS_RSS}/headlines/section/topic/SPORTS?hl=en-GB&gl=GB&ceid=GB%3Aen`);
  });

  it('garde les titres de la fenêtre avec leur éditeur, sans doublon entre flux ; maxRequests et concurrence respectés', async () => {
    const net = fakeHttp({ [GOOGLE_NEWS_RSS]: gnRoute });
    const { run, items } = await collectGoogleNewsItems(testContext(net.fetch, undefined, NOW_DEC));
    expect(run.requests).toBe(40);
    expect(net.calls).toHaveLength(40);
    expect(net.calls[0].headers?.['user-agent']).toBe('Mozilla/5.0 (compatible; DailyBrief/1.0)');
    expect(items).toHaveLength(11);
    expect(items.every((i) => i.lang === 'fr')).toBe(true);
    expect(items[4]).toEqual({
      lang: 'fr',
      title: "Israël: violents heurts à Tel-Aviv lors d'une manifestation pro-Netanyahu contre le gouvernement Eisenkot",
      publisher: 'RFI',
      publisherUrl: 'https://www.rfi.fr',
      publishedAt: '2026-12-20T00:03:42.000Z',
      feed: 'fr-FR une',
    });
    expect(run.candidates).toEqual([]);
    const late = await collectGoogleNewsItems(testContext(fakeHttp({ [GOOGLE_NEWS_RSS]: gnRoute }).fetch, (c) => (c.windowHours = 1), NOW_DEC));
    expect(late.items).toEqual([]);
  });

  it('se coupe après 3 échecs ou sur un 429, sans lire les flux restants', async () => {
    const down = fakeHttp({ [GOOGLE_NEWS_RSS]: { status: 503 } });
    const r = await collectGoogleNewsItems(testContext(down.fetch, (c) => (c.googlenews.concurrency = 1), NOW_DEC));
    expect(r.run.requests).toBe(3);
    expect(r.run.stoppedBy).toMatch(/3 échecs consécutifs/);
    const limited = fakeHttp({ [GOOGLE_NEWS_RSS]: { status: 429 } });
    const r2 = await collectGoogleNewsItems(testContext(limited.fetch, (c) => (c.googlenews.concurrency = 1), NOW_DEC));
    expect(r2.run.requests).toBe(1);
    expect(r2.run.stoppedBy).toBe('HTTP 429');
  });
});

describe('Google News : article retrouvé chez l’éditeur', () => {
  const items = async () => (await collectGoogleNewsItems(testContext(fakeHttp({ [GOOGLE_NEWS_RSS]: gnRoute }).fetch, undefined, NOW_DEC))).items;

  it('sans clé Exa : rien n’est recherché ; les médias hors liste blanche ne le seraient jamais', async () => {
    const run = emptyRun();
    const net = fakeHttp({});
    const stats = await resolveGoogleNews(testContext(net.fetch, undefined, NOW_DEC), await items(), [], undefined, run);
    expect(stats).toEqual({ items: 11, matched: 0, unknownPublisher: 2, outOfPerimeter: 0, lookups: 0, resolved: 0, notLookedUp: 7, lookupsStoppedBy: null });
    expect(net.calls).toHaveLength(0);
    expect(run.candidates).toEqual([]);
  });

  it('un titre déjà collecté (même média, titre voisin) est compté, pas recherché ; médias absents du pool d’abord, full ensuite', async () => {
    const pool = [candidate('https://www.rfi.fr/fr/moyen-orient/20261220-israel-heurts-tel-aviv', "Israël : violents heurts à Tel-Aviv lors d'une manifestation pro-Netanyahu contre le gouvernement Eisenkot")];
    const net = fakeHttp({ [EXA_SEARCH]: { json: { results: [] } } });
    const stats = await resolveGoogleNews(testContext(net.fetch, undefined, NOW_DEC), await items(), pool, KEY, emptyRun());
    expect(stats.matched).toBe(1);
    const bodies = net.calls.map((c) => JSON.parse(c.body!));
    expect(bodies.map((b) => b.includeDomains[0])).toEqual(['franceinfo.fr', 'leparisien.fr', 'lemonde.fr', 'ouest-france.fr', 'lesechos.fr', 'sudouest.fr', 'rfi.fr']);
    expect(bodies[6].query).toBe("Mobilisation du 19 décembre: pour le gouvernement, l'enjeu est de «faire oublier le fiasco du 17 octobre»");
    // R1 : texte demandé pour un domaine full seulement.
    expect(bodies[0].contents).toEqual({ text: { maxCharacters: 20000 } });
    expect(bodies[1].contents).toEqual({ text: false });
    expect(net.calls[0].headers?.['x-api-key']).toBe(KEY);
    expect(stats).toMatchObject({ lookups: 7, resolved: 0, notLookedUp: 0 });
  });

  it('garde un résultat du même média au titre voisin ; refuse un autre média ou un autre sujet ; R1 pour le texte', async () => {
    const exa = (url: string, init?: { body?: string }): Reply => {
      const b = JSON.parse(init!.body!);
      const d = b.includeDomains[0];
      if (d === 'lemonde.fr')
        return { json: { results: [{ url: 'https://www.lemonde.fr/international/article/2026/12/19/israel-manifestants-tel-aviv_1.html', title: 'Israël : des milliers de manifestants défilent à Tel-Aviv à l’appel de Nétanyahou contre le gouvernement Eisenkot', publishedDate: '2026-12-19T22:40:00.000Z', text: 'texte payant' }] } };
      if (d === 'franceinfo.fr')
        return { json: { results: [{ url: 'https://www.franceinfo.fr/environnement/loups-abattage-eleveurs_1.html', title: "Face à l'inquiétude des éleveurs, le gouvernement assouplit les règles d'abattage pour les loups", publishedDate: '2026-12-19T21:40:00.000Z', text: 'Le gouvernement a annoncé samedi...' }] } };
      if (d === 'leparisien.fr') return { json: { results: [{ url: 'https://www.lemonde.fr/autre', title: 'Israël : des milliers de manifestants contre le gouvernement', publishedDate: '2026-12-19T22:00:00.000Z' }] } };
      return { json: { results: [{ url: `https://www.${d}/sans-rapport`, title: 'Résultats du loto de samedi soir', publishedDate: '2026-12-19T22:00:00.000Z' }] } };
    };
    const run = emptyRun();
    const stats = await resolveGoogleNews(testContext(fakeHttp({ [EXA_SEARCH]: exa }).fetch, undefined, NOW_DEC), await items(), [], KEY, run);
    expect(stats).toMatchObject({ lookups: 7, resolved: 2 });
    const byUrl = Object.fromEntries(run.candidates.map((c) => [c.article.url, c.article]));
    expect(byUrl['https://franceinfo.fr/environnement/loups-abattage-eleveurs_1.html']).toMatchObject({ outlet: 'franceinfo', origin: 'googlenews', lang: 'fr', text: 'Le gouvernement a annoncé samedi...' });
    expect(byUrl['https://lemonde.fr/international/article/2026/12/19/israel-manifestants-tel-aviv_1.html']).toMatchObject({ outlet: 'Le Monde', origin: 'googlenews', text: null });
  });

  it('plafond lookups.max ; une clé Exa refusée arrête les recherches suivantes', async () => {
    const capped = fakeHttp({ [EXA_SEARCH]: { json: { results: [] } } });
    const s1 = await resolveGoogleNews(testContext(capped.fetch, (c) => (c.googlenews.lookups.max = 2), NOW_DEC), await items(), [], KEY, emptyRun());
    expect(capped.calls).toHaveLength(2);
    expect(s1).toMatchObject({ lookups: 2, notLookedUp: 5 });
    const refused = fakeHttp({ [EXA_SEARCH]: { status: 401, json: {} } });
    const run = emptyRun();
    const s2 = await resolveGoogleNews(testContext(refused.fetch, undefined, NOW_DEC), await items(), [], KEY, run);
    expect(refused.calls.length).toBeLessThanOrEqual(2);
    expect(s2.lookupsStoppedBy).toBe('HTTP 401');
    expect(run.stoppedBy).toBeNull();
    expect(run.errors[0]).toMatch(/^googlenews exa fr /);
    expect(JSON.stringify(run)).not.toContain(KEY);
  });

  it('R2 : un média espagnol seulement pour l’édition ES', async () => {
    const es = [{ lang: 'es' as const, title: 'El Gobierno aprueba los presupuestos generales del Estado', publisher: 'Le Monde', publisherUrl: 'https://www.lemonde.fr', publishedAt: '2026-12-19T22:00:00.000Z', feed: 'es-ES une' }];
    const stats = await resolveGoogleNews(testContext(fakeHttp({}).fetch, undefined, NOW_DEC), es, [], undefined, emptyRun());
    expect(stats.outOfPerimeter).toBe(1);
  });
});
