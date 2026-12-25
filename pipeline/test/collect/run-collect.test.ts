import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RawCollectionSchema } from '@daily-brief/schema';
import { EXA_SEARCH } from '../../collect/exa';
import { GDELT_DOC } from '../../collect/gdelt';
import { GOOGLE_NEWS_RSS } from '../../collect/googlenews';
import type { HttpFetch } from '../../collect/http';
import { runCollect, type CollectKeys, type RunCollectOptions } from '../../collect/run-collect';
import { THENEWSAPI_BASE } from '../../collect/thenewsapi';
import { WEBZ_LITE } from '../../collect/webz';
import { canReadFull, loadWhitelist } from '../../lib/whitelist';
import { repoPath, WHITELIST_PATH } from '../helpers';
import { apiFixture, CONFIG_PATH, FEEDS_PATH, NOW, RUBRIQUES_PATH } from './source-context';
import { fakeHttp, type Reply } from './fake-http';

const DAY = '2026-11-06';
const KEYS: CollectKeys = { thenewsapi: 'tna-SECRET-123', exa: 'exa-SECRET-456', webz: 'WEBZ-SECRET-789' };
const PAGE = readFileSync(repoPath('fixtures/api/article-euronews.html'), 'utf8');
const RSS = readFileSync(repoPath('fixtures/api/rss-euronews-fr.xml'), 'utf8');
const GN = readFileSync(repoPath('fixtures/api/googlenews-search-fr.xml'), 'utf8');
const EMPTY_FEED = '<?xml version="1.0"?><rss version="2.0"><channel><title>vide</title></channel></rss>';
const wl = loadWhitelist(WHITELIST_PATH);
const FEEDS = JSON.parse(readFileSync(FEEDS_PATH, 'utf8')).feeds.length;

/** Réseau simulé : une réponse par source, les pages des domaines full, 404 ailleurs. */
function network(overrides: Record<string, Reply | ((url: string, init?: { body?: string }) => Reply)> = {}) {
  return fakeHttp({
    [`${THENEWSAPI_BASE}/top`]: (url) =>
      url.includes('language=fr') && url.includes('categories=politics&') && !url.includes('page=') ? { json: apiFixture('thenewsapi-top.json') } : { json: { data: [] } },
    [`${THENEWSAPI_BASE}/similar/`]: { json: apiFixture('thenewsapi-similar.json') },
    // Une recherche sur un seul domaine est celle d'un titre Google News chez son éditeur (Le Monde seulement est retrouvé).
    [EXA_SEARCH]: (_url: string, init?: { body?: string }): Reply =>
      JSON.parse(init?.body ?? '{}').includeDomains?.length === 1
        ? JSON.parse(init!.body!).includeDomains[0] === 'lemonde.fr'
          ? { json: { results: [{ url: 'https://www.lemonde.fr/international/article/2026/12/19/israel-manifestants_1.html', title: 'Israël : des milliers de manifestants défilent à Tel-Aviv à l’appel de Nétanyahou contre le gouvernement Eisenkot', publishedDate: '2026-12-19T22:40:00.000Z' }] } }
          : { json: { results: [] } }
        : { json: apiFixture('exa-search.json') },
    [WEBZ_LITE]: { json: apiFixture('webz-news-lite.json') },
    [GOOGLE_NEWS_RSS]: (url) => ({ body: url.includes('hl=fr') ? GN : EMPTY_FEED, type: 'application/xml; charset=utf-8' }),
    [GDELT_DOC]: (url) => (url.includes('sourcelang%3Afrench') ? { json: apiFixture('gdelt-artlist-fr.json') } : { json: {} }),
    'https://fr.euronews.com/rss': { body: RSS, type: 'application/rss+xml' },
    'https://fr.euronews.com/20': { body: PAGE },
    'https://sudradio.fr/': { body: PAGE },
    'https://eldiario.es/': { body: PAGE },
    ...overrides,
  });
}

/** TheNewsAPI réactivée en découverte principale (configuration d'avant le 20/12/2026). */
const TNA = (c: any) => {
  c.thenewsapi.enabled = true;
  c.primary = 'thenewsapi';
};

function setup(configPatch?: (c: any) => void) {
  const outDir = mkdtempSync(join(tmpdir(), 'collect-'));
  let configPath = CONFIG_PATH;
  if (configPatch) {
    const c = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
    configPatch(c);
    configPath = join(outDir, 'collect.json');
    writeFileSync(configPath, JSON.stringify(c));
  }
  const run = (fetch: HttpFetch, keys: CollectKeys = KEYS, date = DAY, extra: Partial<RunCollectOptions> = {}) =>
    runCollect({ sleep: async () => {}, ...extra, outDir, date, keys, fetch, now: NOW, configPath, rubriquesPath: RUBRIQUES_PATH, feedsPath: FEEDS_PATH, whitelistPath: WHITELIST_PATH });
  return { outDir, dayDir: join(outDir, DAY), run };
}

const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const noSecret = (text: string) => {
  for (const k of Object.values(KEYS)) expect(text).not.toContain(k);
};

describe('runCollect', () => {
  it('mode abonnés : aucun appel à Exa, Webz, Google News, GDELT ni TheNewsAPI, même avec les clés ; seuls les flux RSS de secours', async () => {
    const { outDir, dayDir, run } = setup(TNA);
    const sourcesPath = join(outDir, 'sources.json');
    const backup = ['https://fr.euronews.com/rss', 'https://www.sudradio.fr/feed', 'https://exemple.invalid/hors-feeds.xml'];
    writeFileSync(sourcesPath, JSON.stringify({ mode: 'abonnes', abonnes: { rssBackup: backup } }));
    const net = network();
    const r = await run(net.fetch, KEYS, DAY, { sourcesPath });
    expect(r.exitCode).toBe(0);
    for (const base of [THENEWSAPI_BASE, EXA_SEARCH, WEBZ_LITE, GOOGLE_NEWS_RSS, GDELT_DOC]) expect(net.calls.some((c) => c.url.startsWith(base)), base).toBe(false);
    const feedCalls = net.calls.filter((c) => /rss|feed/.test(c.url)).map((c) => c.url);
    expect(feedCalls.sort()).toEqual(['https://fr.euronews.com/rss', 'https://www.sudradio.fr/feed']);
    expect(r.report).toMatchObject({ mode: 'abonnes', primary: 'rss', degraded: false, sources: { thenewsapi: { used: false }, exa: { used: false }, webz: { used: false }, googlenews: { used: false }, gdelt: { used: false }, rss: { used: true } } });
    expect(r.report.issues.map((i) => i.message)).toContain('mode abonnés : flux de secours absent de feeds.json, ignoré : https://exemple.invalid/hors-feeds.xml');
    expect(r.report.issues.some((i) => /EXA_API_KEY|WEBZ_TOKEN|THENEWSAPI_KEY/.test(i.message))).toBe(false);
    expect(existsSync(join(dayDir, 'raw.json'))).toBe(true);
    // Sans clé : pas d'avertissement non plus.
    const again = await run(network().fetch, {}, DAY, { sourcesPath });
    expect(again.report.issues.some((i) => /EXA_API_KEY|WEBZ_TOKEN|THENEWSAPI_KEY/.test(i.message))).toBe(false);
  });

  it('mode classique explicite (sources.json) : comportement d’avant, le rapport dit le mode', async () => {
    const { outDir, run } = setup();
    const sourcesPath = join(outDir, 'sources.json');
    writeFileSync(sourcesPath, JSON.stringify({ mode: 'classique', abonnes: { rssBackup: ['https://fr.euronews.com/rss'] } }));
    const net = network();
    const r = await run(net.fetch, { exa: KEYS.exa, webz: KEYS.webz }, DAY, { sourcesPath });
    expect(r.report).toMatchObject({ mode: 'classique', primary: 'googlenews' });
    expect(net.calls.some((c) => c.url.startsWith(GOOGLE_NEWS_RSS))).toBe(true);
  });

  it('configuration du 20/12/2026 : Google News principale, GDELT et Exa, sans aucun appel à TheNewsAPI ni avertissement sur sa clé', async () => {
    const { dayDir, run } = setup();
    const net = network();
    const r = await run(net.fetch, { exa: KEYS.exa, webz: KEYS.webz });
    expect(r.exitCode).toBe(0);
    expect(net.calls.some((c) => c.url.startsWith(THENEWSAPI_BASE))).toBe(false);
    expect(r.report.issues.some((i) => /THENEWSAPI_KEY/.test(i.message))).toBe(false);
    expect(r.report).toMatchObject({
      primary: 'googlenews',
      degraded: false,
      sources: { thenewsapi: { used: false, requests: 0 }, googlenews: { used: true, requests: 40, candidates: 1 }, gdelt: { used: true, requests: 6 }, exa: { requests: 27 }, webz: { requests: 3 } },
      budget: { googlenews: { requests: 40, max: 40 }, gdelt: { requests: 6, max: 6 }, exa: { requests: 27, max: 54 } },
      googlenews: { items: 11, unknownPublisher: 2, lookups: 7, resolved: 1 },
    });
    // Titres Google News déjà collectés par GDELT (RFI, franceinfo) : comptés, pas recherchés.
    expect(r.report.googlenews!.matched).toBe(2);
    const raw = RawCollectionSchema.parse(read(join(dayDir, 'raw.json')));
    const lemonde = raw.articles.find((a) => a.origin === 'googlenews')!;
    expect(lemonde).toMatchObject({ outlet: 'Le Monde', text: null, lang: 'fr' });
    expect(raw.articles.filter((a) => a.origin === 'gdelt').map((a) => a.outlet)).toContain('RFI');
    for (const a of raw.articles) if (a.text !== null) expect(canReadFull(wl, a.url), a.url).toBe(true);
    expect(raw.articles.some((a) => a.url.includes('news.google.com'))).toBe(false);
  });

  it('GDELT limité (429) ou Google News en panne : simple avertissement pour GDELT, collecte dégradée sans la découverte principale', async () => {
    const limited = await setup().run(network({ [GDELT_DOC]: { status: 429, body: 'Please limit requests to one every 5 seconds', type: 'text/plain' } }).fetch);
    expect(limited.report.sources.gdelt).toMatchObject({ requests: 1, stoppedBy: 'HTTP 429' });
    expect(limited.report.degraded).toBe(false);
    expect(limited.report.issues).toContainEqual(expect.objectContaining({ level: 'warning', source: 'gdelt', message: expect.stringContaining('HTTP 429') }));
    const down = await setup().run(network({ [GOOGLE_NEWS_RSS]: { status: 503 } }).fetch);
    expect(down.exitCode).toBe(0);
    expect(down.report.sources.googlenews.stoppedBy).toMatch(/échecs consécutifs/);
    expect(down.report.degraded).toBe(true);
  });

  it('TheNewsAPI réactivée : collecte toutes les sources, écrit raw.json et le rapport, texte seulement pour les domaines full', async () => {
    const { dayDir, run } = setup(TNA);
    const net = network();
    const r = await run(net.fetch);
    expect(r.exitCode).toBe(0);
    const raw = RawCollectionSchema.parse(read(join(dayDir, 'raw.json')));
    expect(raw).toMatchObject({ date: DAY, collectedAt: '2026-11-06T04:13:00.000Z' });
    expect(raw.articles.length).toBe(r.report.articles);
    for (const a of raw.articles) if (a.text !== null) expect(canReadFull(wl, a.url), a.url).toBe(true);
    expect(raw.articles.find((a) => a.url.includes('lemonde.fr/planete'))!.text).toBeNull();
    expect(raw.articles.find((a) => a.url.includes('elpais.com'))!.text).toBeNull();
    const report = read(join(dayDir, 'collect-report.json'));
    expect(report).toMatchObject({
      date: DAY,
      exitCode: 0,
      primary: 'thenewsapi',
      sources: { thenewsapi: { used: true, requests: 30 }, exa: { used: true, requests: 27 }, rss: { used: true, requests: FEEDS }, webz: { used: true, requests: 3 } },
      budget: { thenewsapi: { dailyCap: 90, usedBefore: 0, usedThisRun: 30, perBucket: { fr: 10, en: 9, es: 9, similar: 2 } }, exa: { requests: 27, max: 54 }, webz: { requests: 3, max: 3 } },
    });
    expect(report.perLang.fr.light).toBe(true);
    expect(report.perLang.fr.fullTexts).toBe(raw.articles.filter((a) => a.lang === 'fr' && a.text).length);
    expect(report.discardedTexts).toBeGreaterThanOrEqual(2);
    noSecret(readFileSync(join(dayDir, 'raw.json'), 'utf8') + readFileSync(join(dayDir, 'collect-report.json'), 'utf8'));
  });

  it('sans clé : chaque source à clé est ignorée avec un avertissement, aucun appel aux API à clé ; RSS et GDELT suffisent', async () => {
    const { dayDir, run } = setup();
    const net = network();
    const r = await run(net.fetch, {});
    expect(r.exitCode).toBe(0);
    expect(net.calls.some((c) => /api\.(thenewsapi|exa|webz)/.test(c.url))).toBe(false);
    expect(r.report.issues.filter((i) => i.level === 'warning' && /absente/.test(i.message)).map((i) => i.source)).toEqual(['exa', 'googlenews', 'webz']);
    expect(r.report.googlenews).toMatchObject({ lookups: 0, notLookedUp: 7 });
    expect(new Set(read(join(dayDir, 'raw.json')).articles.map((a: { origin: string }) => a.origin))).toEqual(new Set(['rss', 'gdelt']));
    // TheNewsAPI réactivée sans clé : avertissement comme avant.
    const tna = await setup(TNA).run(network().fetch, {});
    expect(tna.report.issues.filter((i) => i.level === 'warning' && /absente/.test(i.message)).map((i) => i.source)).toEqual(['thenewsapi', 'exa', 'googlenews', 'webz']);
  });

  it('rien de collecté : code 2, ancien raw.json supprimé, rapport réécrit', async () => {
    const { dayDir, run } = setup();
    mkdirSync(dayDir, { recursive: true });
    writeFileSync(join(dayDir, 'raw.json'), '{"périmé":true}');
    writeFileSync(join(dayDir, 'collect-report.json'), '{"exitCode":0}');
    const r = await run(fakeHttp({}).fetch, {});
    expect(r.exitCode).toBe(2);
    expect(existsSync(join(dayDir, 'raw.json'))).toBe(false);
    expect(read(join(dayDir, 'collect-report.json'))).toMatchObject({ exitCode: 2, articles: 0 });
  });

  it('une source en panne réseau n’arrête pas les autres et aucun secret ne fuit dans les messages', async () => {
    const { dayDir, run } = setup(TNA);
    const leak = (url: string): Reply => ({ error: new Error(`connect ECONNREFUSED ${url}`) });
    const net = network({ [`${THENEWSAPI_BASE}/top`]: leak, [WEBZ_LITE]: leak, [EXA_SEARCH]: { error: new Error(`refus pour la clé ${KEYS.exa}`) } });
    const r = await run(net.fetch);
    expect(r.exitCode).toBe(0);
    expect(r.report.sources.thenewsapi.errors).toHaveLength(3);
    expect(r.report.sources.webz.errors).toHaveLength(3);
    expect(r.report.sources.exa.errors).toHaveLength(3);
    expect(r.report.sources.rss.candidates).toBeGreaterThan(0);
    noSecret(readFileSync(join(dayDir, 'raw.json'), 'utf8') + readFileSync(join(dayDir, 'collect-report.json'), 'utf8'));
    expect(JSON.stringify(r.report)).toContain('api_token=***');
  });

  it('Exa en découverte principale : TheNewsAPI n’est pas appelée, Exa cherche aussi sans restriction de domaine', async () => {
    const { run } = setup((c) => (c.primary = 'exa'));
    const net = network();
    const r = await run(net.fetch);
    expect(r.report.primary).toBe('exa');
    expect(net.calls.some((c) => c.url.startsWith(THENEWSAPI_BASE))).toBe(false);
    const all = net.calls.filter((c) => c.url === EXA_SEARCH).map((c) => JSON.parse(c.body!));
    // Les recherches d'un titre Google News chez son éditeur (un seul domaine) s'ajoutent, à part.
    const bodies = all.filter((b) => b.includeDomains?.length !== 1);
    expect(all.length - bodies.length).toBe(7);
    expect(bodies).toHaveLength(54);
    expect(bodies.filter((b) => b.includeDomains === undefined).every((b) => (b.contents as { text: unknown }).text === false)).toBe(true);
  });

  it('le plafond de 90 requêtes TheNewsAPI vaut pour la journée : une relance reprend le compte', async () => {
    const { outDir, run } = setup(TNA);
    await run(network().fetch);
    expect(read(join(outDir, 'thenewsapi-usage.json'))).toEqual({ day: '2026-11-06', used: 30 });
    writeFileSync(join(outDir, 'thenewsapi-usage.json'), JSON.stringify({ day: '2026-11-06', used: 90 }));
    const net = network();
    const r = await run(net.fetch);
    expect(net.calls.some((c) => c.url.startsWith(THENEWSAPI_BASE))).toBe(false);
    expect(r.report.budget.thenewsapi).toMatchObject({ usedBefore: 90, usedThisRun: 0 });
  });

  it('chaque requête TheNewsAPI est inscrite au registre aussitôt, même si le passage est interrompu avant l’écriture finale', async () => {
    const { outDir, run } = setup(TNA);
    const ledger = join(outDir, 'thenewsapi-usage.json');
    writeFileSync(ledger, JSON.stringify({ day: '2026-11-06', used: 10 }));
    const seen: number[] = [];
    const base = network();
    const fetch: HttpFetch = async (url, init) => {
      if (url.startsWith(THENEWSAPI_BASE)) seen.push(read(ledger).used);
      return base.fetch(url, init);
    };
    const r = await run(fetch);
    const calls = base.calls.filter((c) => c.url.startsWith(THENEWSAPI_BASE)).length;
    expect(calls).toBe(30);
    // Au moment de chaque appel, la requête qu'il consomme est déjà comptée.
    expect(seen).toEqual(Array.from({ length: calls }, (_, i) => 11 + i));
    expect(read(ledger)).toEqual({ day: '2026-11-06', used: 10 + calls });
    expect(r.report.budget.thenewsapi).toMatchObject({ usedBefore: 10, usedThisRun: calls });
  });

  it('un registre illisible d’un jour antérieur repart de zéro : avertissement dans collect-report.json, registre réécrit', async () => {
    const { outDir, dayDir, run } = setup(TNA);
    const ledger = join(outDir, 'thenewsapi-usage.json');
    writeFileSync(ledger, '{tronqué');
    const old = new Date('2026-11-01T00:00:00Z');
    utimesSync(ledger, old, old);
    const r = await run(network().fetch);
    expect(r.exitCode).toBe(0);
    const report = read(join(dayDir, 'collect-report.json'));
    expect(report.issues).toContainEqual(expect.objectContaining({ level: 'warning', source: 'thenewsapi', message: expect.stringContaining('compte remis à zéro') }));
    expect(report.issues.some((i: { level: string; source?: string }) => i.level === 'error' && i.source === 'thenewsapi')).toBe(false);
    expect(report.budget.thenewsapi).toMatchObject({ usedBefore: 0, usedThisRun: 30 });
    expect(read(ledger)).toEqual({ day: '2026-11-06', used: 30 });
  });

  it('un registre impossible à écrire refuse la requête TheNewsAPI sans arrêter les autres sources', async () => {
    const { outDir, dayDir, run } = setup(TNA);
    mkdirSync(join(outDir, 'thenewsapi-usage.json.tmp'));
    const net = network();
    const r = await run(net.fetch);
    expect(r.exitCode).toBe(0);
    expect(net.calls.some((c) => c.url.startsWith(THENEWSAPI_BASE))).toBe(false);
    expect(net.calls.some((c) => c.url === EXA_SEARCH)).toBe(true);
    expect(net.calls.some((c) => c.url.startsWith('https://fr.euronews.com/rss'))).toBe(true);
    expect(r.report.sources.rss.used).toBe(true);
    expect(r.report.degraded).toBe(true);
    expect(r.report.issues).toContainEqual(expect.objectContaining({ level: 'error', source: 'thenewsapi', message: expect.stringContaining('registre d’usage non écrit') }));
    expect(read(join(dayDir, 'collect-report.json')).exitCode).toBe(0);
  });

  it('le registre ne recule jamais : un compte porté à 80 pendant le passage reste au moins à 80', async () => {
    const { outDir, run } = setup(TNA);
    const ledger = join(outDir, 'thenewsapi-usage.json');
    const base = network();
    const fetch: HttpFetch = async (url, init) => {
      if (url.startsWith(THENEWSAPI_BASE)) writeFileSync(ledger, JSON.stringify({ day: '2026-11-06', used: 80 }));
      return base.fetch(url, init);
    };
    await run(fetch);
    expect(read(ledger).used).toBeGreaterThanOrEqual(80);
  });

  it('le rapport reste un JSON valide et sans secret même si un message cite une URL avec un guillemet', async () => {
    const { dayDir, run } = setup();
    const net = network({
      [WEBZ_LITE]: (url) => ({ error: new Error(`refus ${url} &key=1" fin ?token=${KEYS.webz}"`) }),
    });
    await run(net.fetch);
    const text = readFileSync(join(dayDir, 'collect-report.json'), 'utf8');
    expect(() => JSON.parse(text)).not.toThrow();
    noSecret(text);
    const body = setup();
    await body.run(network({ [WEBZ_LITE]: { body: '&key=1"', type: 'text/plain' } }).fetch);
    const bodyText = readFileSync(join(body.dayDir, 'collect-report.json'), 'utf8');
    expect(() => JSON.parse(bodyText)).not.toThrow();
    noSecret(bodyText);
  });

  it('--date : une date autre que celle de Paris donne un avertissement sur la fenêtre, sans refuser la collecte', async () => {
    const other = await setup().run(network().fetch, KEYS, '2026-11-07');
    expect(other.exitCode).toBe(0);
    expect(other.report.issues).toContainEqual({
      level: 'warning',
      message: 'date demandée 2026-11-07 ≠ aujourd’hui 2026-11-06 à Paris : fenêtre de collecte = 24 h avant maintenant, pas la date demandée',
    });
    const same = await setup().run(network().fetch);
    expect(same.report.issues.some((i) => /fenêtre de collecte/.test(i.message))).toBe(false);
  });

  it('un raw.json qui est un dossier : code 2 et rapport écrit ; un dossier du jour impossible à créer : code 2 sans rapport', async () => {
    const { dayDir, run } = setup();
    mkdirSync(join(dayDir, 'raw.json'), { recursive: true });
    const r = await run(network().fetch);
    expect(r.exitCode).toBe(2);
    expect(read(join(dayDir, 'collect-report.json'))).toMatchObject({ exitCode: 2 });
    expect(r.report.issues.some((i) => i.level === 'error')).toBe(true);
    const blocked = setup();
    writeFileSync(blocked.outDir + '/2026-11-06', 'fichier');
    const b = await blocked.run(network().fetch);
    expect(b.exitCode).toBe(2);
    expect(b.reportWritten).toBe(false);
    expect(b.report.issues[0].message).toMatch(/^dossier de sortie impossible à créer/);
  });

  it('écrit raw.json et le rapport par fichier temporaire renommé : aucun .tmp ne reste', async () => {
    const { dayDir, run } = setup();
    await run(network().fetch);
    expect(existsSync(join(dayDir, 'raw.json.tmp'))).toBe(false);
    expect(existsSync(join(dayDir, 'collect-report.json.tmp'))).toBe(false);
  });

  it('clé refusée (401) : erreur et rapport dégradé, code 0 si des articles sont collectés', async () => {
    const { run } = setup(TNA);
    const r = await run(network({ [`${THENEWSAPI_BASE}/top`]: { status: 401, json: {} } }).fetch);
    expect(r.exitCode).toBe(0);
    expect(r.report.degraded).toBe(true);
    expect(r.report.sources.thenewsapi.stoppedBy).toBe('HTTP 401');
    expect(r.report.issues.some((i) => i.level === 'error' && i.source === 'thenewsapi' && /HTTP 401/.test(i.message))).toBe(true);
    expect((await setup(TNA).run(network().fetch)).report.degraded).toBe(false);
  });

  it('Webz refuse le jeton (401, 20/11/2026) : le rapport nomme la clé à corriger, en première erreur', async () => {
    const { run } = setup();
    const r = await run(network({ [WEBZ_LITE]: { status: 401, json: {} } }).fetch);
    expect(r.exitCode).toBe(0);
    expect(r.report.degraded).toBe(true);
    expect(r.report.sources.webz.stoppedBy).toBe('HTTP 401');
    const errors = r.report.issues.filter((i) => i.level === 'error');
    expect(errors[0]).toEqual({ level: 'error', source: 'webz', message: 'WEBZ_TOKEN refusée par Webz (HTTP 401) : clé invalide, expirée ou mal copiée, à corriger dans Vault' });
    const quota = await setup(TNA).run(network({ [`${THENEWSAPI_BASE}/top`]: { status: 402, json: {} } }).fetch);
    expect(quota.report.issues.find((i) => i.level === 'error')?.message).toBe('THENEWSAPI_KEY : quota épuisé chez TheNewsAPI (HTTP 402)');
  });

  it('échéance globale : les appels restants s’arrêtent et le rapport le dit', async () => {
    const { run } = setup(TNA);
    const net = network({ [`${THENEWSAPI_BASE}/top`]: { hang: true } });
    const t0 = Date.now();
    const r = await run(net.fetch, KEYS, DAY, { deadlineMs: 50 });
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(r.report.issues).toContainEqual(expect.objectContaining({ level: 'error', message: expect.stringContaining('délai global dépassé') }));
    expect(r.report.degraded).toBe(true);
    expect(net.calls.filter((c) => c.url === EXA_SEARCH)).toHaveLength(0);
  });

  it('édition allégée : seuls les textes d’au moins minChars caractères comptent', async () => {
    const long = setup((c) => {
      c.lightThreshold = 1;
      c.fulltext.minChars = 20;
    });
    const a = await long.run(network().fetch);
    expect(a.report.perLang.fr.fullTexts).toBeGreaterThan(0);
    expect(a.report.perLang.fr.light).toBe(false);
    const short = setup((c) => {
      c.lightThreshold = 1;
      c.fulltext.minChars = 100_000;
    });
    const raw = await short.run(network().fetch);
    const shortTexts = read(join(short.dayDir, 'raw.json')).articles.filter((x: { lang: string; text: string | null }) => x.lang === 'fr' && x.text !== null);
    expect(shortTexts.length).toBeGreaterThan(0);
    expect(raw.report.perLang.fr.light).toBe(true);
  });

  it('langue : un article espagnol dont le texte est en anglais est écarté, avec un avertissement', async () => {
    const english = '<html><head><title>x</title></head><body><article>' + '<p>The government said on Tuesday that the plan was approved by the parliament, which has been debating it for a year, and that it will be in force from January.</p>'.repeat(6) + '</article></body></html>';
    const feed = '<?xml version="1.0"?><rss version="2.0"><channel><title>elDiario.es</title><item><title>The government approves the plan</title><link>https://www.eldiario.es/en/plan</link><pubDate>Fri, 06 Nov 2026 03:00:00 GMT</pubDate></item></channel></rss>';
    const { dayDir, run } = setup();
    const r = await run(network({ 'https://www.eldiario.es/rss/': { body: feed, type: 'application/rss+xml' }, 'https://eldiario.es/en/': { body: english } }).fetch);
    const articles: { url: string; lang: string; text: string | null }[] = read(join(dayDir, 'raw.json')).articles;
    expect(articles.filter((a) => a.url.includes('/en/'))).toEqual([]);
    // Le texte espagnol fourni par Webz pour eldiario.es reste.
    expect(articles.some((a) => a.url.includes('eldiario.es') && a.lang === 'es' && a.text !== null)).toBe(true);
    expect(r.report.issues.some((i) => i.level === 'warning' && /^langue : 1 article\(s\).*\(eldiario\.es\)$/.test(i.message))).toBe(true);
  });

  it('un registre illisible du jour (quota réputé épuisé) rend le rapport dégradé', async () => {
    const { outDir, run } = setup(TNA);
    writeFileSync(join(outDir, 'thenewsapi-usage.json'), '{tronqué');
    const r = await run(network().fetch);
    expect(r.exitCode).toBe(0);
    expect(r.report.degraded).toBe(true);
  });

  it('raw.json écrit mais rapport impossible à écrire : code 2', async () => {
    const { dayDir, run } = setup();
    mkdirSync(join(dayDir, 'collect-report.json.tmp'), { recursive: true });
    writeFileSync(join(dayDir, 'collect-report.json.tmp', 'x'), 'x');
    const r = await run(network().fetch);
    expect(r.reportWritten).toBe(false);
    expect(r.exitCode).toBe(2);
    expect(r.started).toBe(true);
  });

  it('rapport dégradé : une source coupée (429), le réseau en panne, ou aucune clé', async () => {
    const limited = await setup(TNA).run(network({ [`${THENEWSAPI_BASE}/top`]: { status: 429, json: {} } }).fetch);
    expect(limited.report.sources.thenewsapi.stoppedBy).toBe('HTTP 429');
    expect(limited.report.degraded).toBe(true);
    const down = await setup().run((async () => {
      throw new Error('réseau coupé');
    }) as HttpFetch);
    expect(down.exitCode).toBe(2);
    expect(down.report.degraded).toBe(true);
    const noKeys = await setup().run(network().fetch, {});
    expect(noKeys.exitCode).toBe(0);
    expect(noKeys.report.degraded).toBe(true);
    expect((await setup().run(network().fetch)).report.degraded).toBe(false);
    expect((await setup(TNA).run(network().fetch)).report.degraded).toBe(false);
  });

  it('rapport dégradé : la découverte principale ne donne aucun candidat', async () => {
    const r = await setup(TNA).run(network({ [`${THENEWSAPI_BASE}/top`]: { json: { data: [] } } }).fetch);
    expect(r.exitCode).toBe(0);
    expect(r.report.sources.thenewsapi.candidates).toBe(0);
    expect(r.report.degraded).toBe(true);
  });

  it('code 2 = pas de raw.json : un rapport impossible à écrire retire aussi raw.json', async () => {
    const { dayDir, run } = setup();
    mkdirSync(join(dayDir, 'collect-report.json.tmp'), { recursive: true });
    writeFileSync(join(dayDir, 'collect-report.json.tmp', 'x'), 'x');
    const r = await run(network().fetch);
    expect(r.exitCode).toBe(2);
    expect(existsSync(join(dayDir, 'raw.json'))).toBe(false);
    expect(existsSync(join(dayDir, 'raw.json.tmp'))).toBe(false);
  });

  it('refuse une date invalide sans rien écrire, et une configuration invalide avec un rapport', async () => {
    const { outDir, run } = setup();
    const bad = await run(fakeHttp({}).fetch, KEYS, '../2026-13-45');
    expect(bad.exitCode).toBe(2);
    expect(existsSync(join(outDir, '2026-13-45'))).toBe(false);
    const broken = setup((c) => (c.thenewsapi.budget.total = 120));
    const r = await broken.run(fakeHttp({}).fetch);
    expect(r.exitCode).toBe(2);
    expect(read(join(broken.dayDir, 'collect-report.json')).issues[0].message).toMatch(/^configuration illisible/);
  });
});
