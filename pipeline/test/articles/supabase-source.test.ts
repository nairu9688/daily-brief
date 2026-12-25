import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ARTICLES_PATH } from '../../articles/config';
import { parseArticleFile } from '../../articles/article-file';
import { MAX_PAGES, PAGE_SIZE, runArticlesFromSupabase } from '../../articles/supabase-source';
import { createSupabaseClient } from '../../supabase/client';
import { FAKE_KEY, FAKE_URL, fakeSupabase, type FakeSupabase } from '../supabase/fake-supabase';
import { createTestDb, rows, rpc, type TestDb } from '../supabase/pg';

/**
 * Relève des dépôts Supabase par brief:articles : les fiches déposées par l'agent (rôle anon + jeton, vraie
 * fonction SQL dans PGlite) sont relues avec la clé service par un faux Supabase, sans réseau, puis passent
 * exactement le contrôle des messages Gmail.
 */
const TOKEN = 'f'.repeat(64);
const ME = 'nanigeek@gmail.com';
let db: TestDb;
let today: string;
let fake: FakeSupabase;

const LEMONDE = 'https://www.lemonde.fr/politique/article/2026/11/05/le-senat-adopte-le-budget_1.html';
/** Ligne de 60 caractères suivie d'une autre ligne : Gmail l'aurait repliée, un dépôt la garde telle quelle. */
const LONG = 'Le Sénat a adopté le budget dans la nuit de mardi à mercredi.';
const TEXT = `## Résumé\n\n${LONG}\nLa suite du paragraphe.\n\n« Nous ne céderons pas », a déclaré la ministre.`;

function body(h: Record<string, string> = {}): string {
  const all = { Source: 'Le Monde', Titre: 'Le Sénat adopte le budget', Auteur: 'Claire Gatinois', Date: today, Langue: 'fr', URL: LEMONDE, Rubrique: 'politique', Complet: 'oui', ...h };
  return `${Object.entries(all)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')}\n---\n${TEXT}`;
}

async function deposit(h: Record<string, string> = {}, subject?: string) {
  const b = body(h);
  const title = h.Titre ?? 'Le Sénat adopte le budget';
  return rpc<{ ok: boolean; id: string }>(db, 'deposer_fiche', { p_token: TOKEN, p_date: today, p_subject: subject ?? `[DB-article] ${today} · ${h.Source ?? 'Le Monde'} · ${title}`, p_body: b }, 'anon');
}

function setup(articles: Record<string, unknown> = { enabled: true }) {
  const outDir = mkdtempSync(join(tmpdir(), 'depot-'));
  const configPath = join(outDir, 'articles.json');
  writeFileSync(configPath, JSON.stringify({ ...JSON.parse(readFileSync(ARTICLES_PATH, 'utf8')), ...articles }));
  const sourcesPath = join(outDir, 'sources.json');
  writeFileSync(sourcesPath, JSON.stringify({ mode: 'classique', abonnes: { rssBackup: ['https://www.france24.com/fr/rss'] } }));
  return { outDir, configPath, sourcesPath };
}
const client = () => createSupabaseClient({ url: FAKE_URL, serviceKey: FAKE_KEY }, fake.fetch);
const rpcCalls = (fn: string) => fake.calls.filter((c) => c.path === `/rest/v1/rpc/${fn}`).length;

beforeAll(async () => {
  db = await createTestDb();
  today = (await rows<{ d: string }>(db, `select to_char((now() at time zone 'Europe/Paris')::date, 'YYYY-MM-DD') as d`))[0].d;
  await db.query(`insert into private.app_settings (key, value) values ('depot_fiches_token_sha256', $1)`, [createHash('sha256').update(TOKEN).digest('hex')]);
}, 60_000);
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.exec('truncate public.fiches_abonnes');
  fake = fakeSupabase(db);
});

describe('runArticlesFromSupabase', () => {
  it('relève les dépôts acceptés, les écrit dans articles/supabase/<id>.json au format Gmail, puis les fiches et l’index', async () => {
    const a = await deposit();
    const b = await deposit({ Titre: 'Budget : la CMP convoquée', Rubrique: 'économie', URL: `${LEMONDE}?cmp` });
    await deposit({ Titre: 'Refusée' }, 'objet mal formé');
    const { outDir, configPath, sourcesPath } = setup();
    const { exitCode, report } = await runArticlesFromSupabase({ outDir, date: today, configPath, sourcesPath, client: client() });
    expect(exitCode).toBe(0);
    expect(report).toMatchObject({ origin: 'supabase', deposits: { accepted: 2, rejected: 1 }, counts: { fr: 2, en: 0, es: 0 } });
    expect(report.issues.map((i) => i.message)).toContainEqual(expect.stringMatching(/1 dépôt\(s\) refusé\(s\)/));
    const dir = join(outDir, today, 'articles', 'supabase');
    expect(readdirSync(dir).sort()).toEqual([`${a.id}.json`, `${b.id}.json`].sort());
    const saved = JSON.parse(readFileSync(join(dir, `${a.id}.json`), 'utf8'));
    expect(Object.keys(saved).sort()).toEqual(['date', 'from', 'id', 'subject', 'text']);
    expect(saved).toMatchObject({ id: a.id, from: ME, subject: `[DB-article] ${today} · Le Monde · Le Sénat adopte le budget`, text: body() });
    expect(Number.isNaN(Date.parse(saved.date))).toBe(false);
    expect(report.written.map((w) => w.messageId)).toEqual([a.id, b.id]);
    const md = parseArticleFile(readFileSync(join(outDir, today, 'articles', report.written[0].file), 'utf8'))!;
    expect(md).toMatchObject({ article: a.id, outlet: 'lemonde.fr', complete: true });
    // Aucun client mail : la ligne de 60 caractères n'est pas recollée à la suivante.
    expect(md.body).toContain(`${LONG}\nLa suite du paragraphe.`);
    expect(readFileSync(join(outDir, today, 'articles', 'index.md'), 'utf8')).toContain('2 fiches : FR 2, EN 0, ES 0');
    expect(JSON.parse(readFileSync(join(outDir, today, 'articles-report.json'), 'utf8'))).toMatchObject({ origin: 'supabase', deposits: { accepted: 2, rejected: 1 } });
  });

  it('les contrôles de brief:articles s’appliquent : média d’une autre URL, plafond par rubrique', async () => {
    await deposit({ Titre: 'Mauvaise URL', URL: 'https://www.lefigaro.fr/a' });
    for (let i = 1; i <= 3; i++) await deposit({ Titre: `Sujet ${i}`, URL: `${LEMONDE}?n=${i}` });
    const { outDir, configPath, sourcesPath } = setup({ enabled: true, maxPerRubric: 2 });
    const { report } = await runArticlesFromSupabase({ outDir, date: today, configPath, sourcesPath, client: client() });
    expect(report.written).toHaveLength(2);
    expect(report.skipped.map((s) => s.reason).sort()).toEqual([expect.stringMatching(/URL d’un autre média/), expect.stringMatching(/plafond de la rubrique/)]);
  });

  it('relit page par page (25 par appel) jusqu’à une page incomplète', async () => {
    for (let i = 1; i <= PAGE_SIZE + 3; i++) await deposit({ Titre: `Sujet ${i}` });
    const { outDir, configPath, sourcesPath } = setup();
    await runArticlesFromSupabase({ outDir, date: today, configPath, sourcesPath, client: client() });
    expect(rpcCalls('fiches_du_jour')).toBe(2);
    expect(readdirSync(join(outDir, today, 'articles', 'supabase'))).toHaveLength(PAGE_SIZE + 3);
    expect(MAX_PAGES * PAGE_SIZE).toBeGreaterThanOrEqual(300);
  });

  it('remplace une ancienne relève du même jour', async () => {
    const { outDir, configPath, sourcesPath } = setup();
    const dir = join(outDir, today, 'articles', 'supabase');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ancien.json'), '{}');
    const a = await deposit();
    await runArticlesFromSupabase({ outDir, date: today, configPath, sourcesPath, client: client() });
    expect(readdirSync(dir)).toEqual([`${a.id}.json`]);
  });

  it('essai à blanc : relève et contrôle tout, n’écrit rien', async () => {
    await deposit();
    const { outDir, configPath, sourcesPath } = setup({ enabled: false });
    const { exitCode, report } = await runArticlesFromSupabase({ outDir, date: today, configPath, sourcesPath, client: client(), dryRun: true });
    expect(exitCode).toBe(0);
    expect(report.written).toHaveLength(1);
    expect(existsSync(join(outDir, today))).toBe(false);
  });

  it('interrupteur éteint (mode classique, enabled: false) : aucun appel à Supabase', async () => {
    await deposit();
    const { outDir, configPath, sourcesPath } = setup({ enabled: false });
    const { exitCode, report } = await runArticlesFromSupabase({ outDir, date: today, configPath, sourcesPath, client: client() });
    expect(exitCode).toBe(0);
    expect(report.written).toEqual([]);
    expect(fake.calls).toEqual([]);
  });

  it('mode abonnés : relève même avec enabled: false', async () => {
    await deposit();
    const { outDir, configPath, sourcesPath } = setup({ enabled: false });
    writeFileSync(sourcesPath, JSON.stringify({ mode: 'abonnes', abonnes: { rssBackup: ['https://www.france24.com/fr/rss'] } }));
    const { report } = await runArticlesFromSupabase({ outDir, date: today, configPath, sourcesPath, client: client() });
    expect(report).toMatchObject({ mode: 'abonnes', enabled: true, origin: 'supabase' });
    expect(report.written).toHaveLength(1);
  });

  it('Supabase en panne : code 2, erreur sans clé, la copie déjà relevée ce jour-là est lue', async () => {
    const a = await deposit();
    const { outDir, configPath, sourcesPath } = setup();
    await runArticlesFromSupabase({ outDir, date: today, configPath, sourcesPath, client: client() });
    fake.intercept = () => ({ status: 503, json: { message: 'indisponible' } });
    const { exitCode, report } = await runArticlesFromSupabase({ outDir, date: today, configPath, sourcesPath, client: client() });
    expect(exitCode).toBe(2);
    expect(report.issues[0]).toMatchObject({ level: 'error', message: expect.stringMatching(/relève des fiches Supabase impossible : Supabase fiches_du_jour : HTTP 503/) });
    expect(JSON.stringify(report)).not.toContain(FAKE_KEY);
    expect(report.written.map((w) => w.messageId)).toEqual([a.id]);
    expect(JSON.parse(readFileSync(join(outDir, today, 'articles-report.json'), 'utf8')).exitCode).toBe(2);
  });

  it('sans configuration Supabase : code 2, aucune fiche, index vide', async () => {
    const { outDir, configPath, sourcesPath } = setup();
    const { exitCode, report } = await runArticlesFromSupabase({ outDir, date: today, configPath, sourcesPath, client: null, clientError: 'SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY absente' });
    expect(exitCode).toBe(2);
    expect(report.issues[0].message).toMatch(/Supabase indisponible \(SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY absente\)/);
    expect(report.written).toEqual([]);
    expect(readFileSync(join(outDir, today, 'articles', 'index.md'), 'utf8')).toContain('Aucune fiche reçue.');
  });

  it('réponse inattendue de fiches_du_jour : code 2', async () => {
    const { outDir, configPath, sourcesPath } = setup();
    fake.intercept = (c) => (c.path.endsWith('/fiches_du_jour') ? { json: { fiches: [{ id: 'pas-un-uuid' }], rejected: 0 } } : undefined);
    const { exitCode, report } = await runArticlesFromSupabase({ outDir, date: today, configPath, sourcesPath, client: client() });
    expect(exitCode).toBe(2);
    expect(report.issues[0].message).toMatch(/réponse inattendue/);
  });
});
