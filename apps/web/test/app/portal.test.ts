// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetFixtureState } from '@/lib/data/fixture';
import { GET as edition, OPTIONS as editionOptions } from '@/app/api/portal/edition/route';
import { GET as editions } from '@/app/api/portal/editions/route';
import { parseLimit } from '@/lib/portal';

/** Les deux routes de l'API publique de Portal OS, en mode FIXTURE=1 (fixtures/brief-2026-11-06.json). */

const get = (route: (r: Request) => Promise<Response>, query = '') => route(new Request(`http://brief.example/api/portal/x${query}`));

/** Clés de tous les objets du JSON, à toute profondeur. */
function keysDeep(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) for (const x of v) keysDeep(x, out);
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) (out.add(k), keysDeep(x, out));
  return out;
}

beforeEach(() => {
  resetFixtureState();
  vi.stubEnv('FIXTURE', '1');
  vi.stubEnv('VERCEL', '');
  vi.stubEnv('FIXTURE_TODAY', '');
  vi.stubEnv('FIXTURE_LIGHT', '');
});
afterEach(() => vi.unstubAllEnvs());

function expectPortalHeaders(r: Response) {
  expect(r.headers.get('access-control-allow-origin')).toBe('*');
  expect(r.headers.get('cache-control')).toBe('public, s-maxage=600');
  expect(r.headers.get('content-type')).toMatch(/^application\/json/);
  expect(r.headers.get('set-cookie')).toBeNull();
}

describe('GET /api/portal/edition', () => {
  it('sans paramètre : la dernière édition publiée, en français, avec les en-têtes CORS et cache', async () => {
    const r = await get(edition);
    expect(r.status).toBe(200);
    expectPortalHeaders(r);
    const body = await r.json();
    expect(body).toMatchObject({ date: '2026-11-06', lang: 'fr', langs: ['fr', 'en', 'es'], light: false, generatedAt: '2026-11-06T04:41:00.000Z' });
    expect(body.headline).toMatch(/Lecornu/);
    expect(body.morningBrief).toHaveLength(5);
    expect(body.sections.map((s: { key: string }) => s.key)).toEqual(['pol', 'int', 'env', 'eco', 'ent', 'dro', 'tec', 'spo']);
    expect(body.vocab).toBeNull();
  });

  it('la forme d’un sujet : sources { outlet, url }, visuel sans géométrie, rien de privé', async () => {
    const body = await (await get(edition, '?date=2026-11-06&lang=en')).json();
    expect(body.lang).toBe('en');
    const stories = body.sections.flatMap((s: { stories: unknown[] }) => s.stories);
    expect(stories.length).toBeGreaterThan(0);
    for (const st of stories) {
      expect(Object.keys(st).sort()).toEqual(['divergences', 'id', 'kicker', 'prepa', 'quote', 'sources', 'stats', 'summary', 'title', 'visual']);
      for (const src of st.sources) expect(Object.keys(src).sort()).toEqual(['outlet', 'url']);
      for (const x of st.stats) expect(Object.keys(x).sort()).toEqual(['label', 'sourceUrl', 'value']);
      if (st.quote) expect(Object.keys(st.quote).sort()).toEqual(['sourceUrl', 'speaker', 'text', 'translation']);
      if (st.visual.type === 'map') expect(Object.keys(st.visual).sort()).toEqual(['caption', 'places', 'projection', 'type']);
      else expect(Object.keys(st.visual).sort()).toEqual(['photo', 'query', 'type']);
    }
    const brief = body.sections.find((s: { briefs: unknown[] }) => s.briefs.length > 0).briefs[0];
    expect(Object.keys(brief).sort()).toEqual(['outlet', 'title', 'url']);
    expect(body.vocab.words.length).toBeGreaterThan(0);
    for (const w of body.vocab.words) expect(Object.keys(w).sort()).toEqual(['example', 'pos', 'term', 'translation']);
    // Ni Threads (suivi), ni Vocab personnel (cases, Anki), ni fichiers (URL signées), ni runs.
    const keys = keysDeep(body);
    for (const k of ['thread', 'followed', 'selected', 'ankiStatus', 'hasAudio', 'hasPdf', 'audioScript', 'steps', 'notes', 'readFull']) expect(keys.has(k), k).toBe(false);
  });

  it('suit une date et une langue explicites, et marque une édition allégée', async () => {
    vi.stubEnv('FIXTURE_LIGHT', 'es');
    const body = await (await get(edition, '?lang=es&date=2026-11-06')).json();
    expect(body).toMatchObject({ date: '2026-11-06', lang: 'es', light: true, langs: ['fr', 'en', 'es'] });
  });

  it('sans date, prend la dernière édition au plus tard aujourd’hui', async () => {
    vi.stubEnv('FIXTURE_TODAY', '2026-11-09');
    expect((await (await get(edition, '?lang=en')).json()).date).toBe('2026-11-06');
    vi.stubEnv('FIXTURE_TODAY', '2026-11-05');
    const r = await get(edition);
    expect(r.status).toBe(404);
    expectPortalHeaders(r);
  });

  it('400 pour une langue ou une date invalide, 404 pour un jour sans édition', async () => {
    for (const q of ['?lang=de', '?lang=', '?date=2026-02-30', '?date=06-11-2026', '?date=2026-11-06&lang=FR']) {
      const r = await get(edition, q);
      expect(r.status, q).toBe(400);
      expectPortalHeaders(r);
      expect(await r.json(), q).toHaveProperty('error');
    }
    expect((await get(edition, '?date=2026-11-05')).status).toBe(404);
  });

  it('répond à la pré-vérification CORS', async () => {
    const r = editionOptions();
    expect(r.status).toBe(204);
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
    expect(r.headers.get('access-control-allow-methods')).toBe('GET, OPTIONS');
  });
});

describe('erreur du serveur', () => {
  it('503 sans cache, sans détail, quand la source est inutilisable', async () => {
    vi.stubEnv('VERCEL', '1'); // FIXTURE=1 refusé sur Vercel : la source lève une erreur de configuration
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const r of [await get(edition), await get(editions)]) {
      expect(r.status).toBe(503);
      expect(r.headers.get('cache-control')).toBe('no-store');
      expect(r.headers.get('access-control-allow-origin')).toBe('*');
      expect(await r.json()).toEqual({ error: 'données indisponibles' });
    }
    spy.mockRestore();
  });
});

describe('GET /api/portal/editions', () => {
  it('liste les jours publiés, du plus récent au plus ancien : [{ date, langs, light }]', async () => {
    vi.stubEnv('FIXTURE_LIGHT', 'fr,es');
    const r = await get(editions);
    expect(r.status).toBe(200);
    expectPortalHeaders(r);
    expect(await r.json()).toEqual([{ date: '2026-11-06', langs: ['fr', 'en', 'es'], light: ['fr', 'es'] }]);
  });

  it('ne remonte que sur la fenêtre de recherche (2 × limit + 31 jours)', async () => {
    vi.stubEnv('FIXTURE_TODAY', '2026-12-10');
    expect(await (await get(editions, '?limit=1')).json()).toEqual([]);
    expect(await (await get(editions, '?limit=14')).json()).toHaveLength(1);
  });

  it('400 pour une limite invalide', async () => {
    for (const q of ['?limit=0', '?limit=61', '?limit=abc', '?limit=1.5', '?limit=-3']) {
      const r = await get(editions, q);
      expect(r.status, q).toBe(400);
      expectPortalHeaders(r);
    }
    expect([parseLimit(null), parseLimit(''), parseLimit('1'), parseLimit('60'), parseLimit('007')]).toEqual([14, 14, 1, 60, 7]);
  });
});
