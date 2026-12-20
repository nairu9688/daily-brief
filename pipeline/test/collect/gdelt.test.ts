import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cleanGdeltTitle, collectGdelt, GDELT_DOC, gdeltDate, gdeltLang, gdeltUrl } from '../../collect/gdelt';
import { repoPath } from '../helpers';
import { apiFixture, NOW_DEC, testContext } from './source-context';
import { fakeHttp } from './fake-http';

const TOO_MANY = readFileSync(repoPath('fixtures/api/gdelt-429.txt'), 'utf8');

describe('GDELT DOC 2.0', () => {
  it('URL ArtList : requête de la configuration, JSON, fenêtre de 24 h, plus récents d’abord, nombre borné', () => {
    const u = new URL(gdeltUrl('(gouvernement OR budget) sourcelang:french sourcecountry:france', { maxRecords: 150, hours: 24 }));
    expect(u.origin + u.pathname).toBe(GDELT_DOC);
    expect(Object.fromEntries(u.searchParams)).toEqual({
      query: '(gouvernement OR budget) sourcelang:french sourcecountry:france',
      mode: 'ArtList',
      format: 'json',
      maxrecords: '150',
      timespan: '24h',
      sort: 'DateDesc',
    });
  });

  it('dates, langues et titres à la manière de GDELT', () => {
    expect(gdeltDate('20261219T141500Z')).toBe('2026-12-19T14:15:00.000Z');
    expect(gdeltDate('pas une date')).toBeNull();
    expect(gdeltDate(undefined)).toBeNull();
    expect(gdeltLang('French', 'en')).toBe('fr');
    expect(gdeltLang('', 'es')).toBe('es');
    expect(gdeltLang('German', 'fr')).toBe('german');
    expect(cleanGdeltTitle('Pour le gouvernement , l \' enjeu est de « faire oublier »')).toBe('Pour le gouvernement, l’enjeu est de « faire oublier »');
  });

  it('collecte les articles dans la fenêtre, sans texte, et écarte autre langue, hors fenêtre, sans date et mal formés', async () => {
    const net = fakeHttp({ [GDELT_DOC]: (url) => (url.includes('sourcelang%3Afrench') ? { json: apiFixture('gdelt-artlist-fr.json') } : { json: {} }) });
    const run = await collectGdelt(testContext(net.fetch, undefined, NOW_DEC));
    expect(run.requests).toBe(6);
    expect(run.candidates.map((c) => c.article.url)).toEqual([
      'https://rfi.fr/fr/france/20261219-mobilisation-du-19-decembre-gouvernement-fiasco-17-octobre',
      'https://lemonde.fr/politique/article/2026/12/19/budget-2027-le-gouvernement-pourrait-geler-de-nouveaux-credits_6650000_823448.html',
      'https://franceinfo.fr/politique/gouvernement/face-a-l-inquietude-des-eleveurs-le-gouvernement-assouplit-les-regles-d-abattage-pour-les-loups_7650000.html',
      'https://journal-inconnu.fr/budget-collectivites-coupes',
    ]);
    const [rfi, , , inconnu] = run.candidates.map((c) => c.article);
    expect(rfi).toMatchObject({ outlet: 'RFI', lang: 'fr', origin: 'gdelt', text: null, publishedAt: '2026-12-19T14:15:00.000Z' });
    expect(rfi.title).toBe('Mobilisation du 19 décembre : pour le gouvernement, l’enjeu est de « faire oublier le fiasco du 17 octobre »');
    expect(inconnu.outlet).toBe('journal-inconnu.fr');
    expect(run.undated).toBe(1);
    expect(run.stoppedBy).toBeNull();
  });

  it('une requête à la fois, espacée d’au moins minIntervalMs, FR, EN, ES en alternance, maxRequests au plus', async () => {
    const net = fakeHttp({ [GDELT_DOC]: { json: {} } });
    const waits: number[] = [];
    const ctx = { ...testContext(net.fetch, (c) => (c.gdelt.maxRequests = 4), NOW_DEC), sleep: async (ms: number) => void waits.push(ms) };
    const run = await collectGdelt(ctx);
    expect(run.requests).toBe(4);
    expect(waits).toEqual([5500, 5500, 5500]);
    expect(net.calls.map((c) => new URL(c.url).searchParams.get('query')!.match(/sourcelang:(\w+)/)![1])).toEqual(['french', 'english', 'spanish', 'french']);
    expect(net.calls[0].headers?.['user-agent']).toBe('Mozilla/5.0 (compatible; DailyBrief/1.0)');
  });

  it('limite de débit (429, réponse réelle du 20/12/2026) : source coupée dès la première réponse, sans attente inutile', async () => {
    const net = fakeHttp({ [GDELT_DOC]: { status: 429, body: TOO_MANY, type: 'text/plain' } });
    const waits: number[] = [];
    const run = await collectGdelt({ ...testContext(net.fetch, undefined, NOW_DEC), sleep: async (ms) => void waits.push(ms) });
    expect(net.calls).toHaveLength(1);
    expect(waits).toEqual([]);
    expect(run.stoppedBy).toBe('HTTP 429');
    expect(run.errors).toEqual([expect.stringMatching(/^gdelt fr #1 : HTTP 429 \(https:\/\/api\.gdeltproject\.org\/.*\) — source coupée$/)]);
  });

  it('toute autre erreur HTTP coupe aussi la source ; une requête refusée en texte ne coupe que cette requête', async () => {
    const down = fakeHttp({ [GDELT_DOC]: { status: 503, body: 'indisponible' } });
    expect((await collectGdelt(testContext(down.fetch, undefined, NOW_DEC))).stoppedBy).toBe('HTTP 503');
    expect(down.calls).toHaveLength(1);
    const text = fakeHttp({ [GDELT_DOC]: { body: 'The specified phrase is too short.\n', type: 'text/html' } });
    const run = await collectGdelt(testContext(text.fetch, undefined, NOW_DEC));
    expect(run.requests).toBe(6);
    expect(run.stoppedBy).toBeNull();
    expect(run.errors[0]).toBe('gdelt fr #1 : requête refusée par GDELT : The specified phrase is too short.');
  });

  it('délai dépassé : coupée ; corps trop lourd : refusé', async () => {
    const slow = fakeHttp({ [GDELT_DOC]: { hang: true } });
    const run = await collectGdelt(testContext(slow.fetch, (c) => (c.gdelt.timeoutMs = 20), NOW_DEC));
    expect(run.stoppedBy).toBe('délai dépassé');
    const big = fakeHttp({ [GDELT_DOC]: { json: { articles: [] }, headers: { 'content-length': '9000000' } } });
    const r2 = await collectGdelt(testContext(big.fetch, undefined, NOW_DEC));
    expect(r2.errors[0]).toMatch(/corps trop lourd/);
  });

  it('désactivée ou sans requête : aucun appel', async () => {
    const net = fakeHttp({});
    const run = await collectGdelt(testContext(net.fetch, (c) => (c.gdelt.maxRequests = 0), NOW_DEC));
    expect(run.requests).toBe(0);
    expect(net.calls).toHaveLength(0);
  });
});
