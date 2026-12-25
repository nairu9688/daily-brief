import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { repoPath } from '../helpers';
import { createTestDb, rows, rpc, type TestDb } from '../supabase/pg';

/**
 * valider-fiche.py --deposer et --bilan : le script de l'agent appelle un serveur HTTP local qui joue PostgREST
 * (clé publique exigée, rôle anon, en-têtes passés dans request.headers) devant les vraies fonctions SQL de 0006
 * et 0007 dans PGlite. Aucun appel réseau. Le jeton part dans l'en-tête X-Depot-Token, pas dans le corps.
 */
const SCRIPT = repoPath('docs/agent-abonnes/valider-fiche.py');
const KIT = repoPath('docs/agent-abonnes');
const python = spawnSync('python3', ['--version']).status === 0;
const TOKEN = 'c'.repeat(64);
const PUBLISHABLE = 'sb_publishable_test_0123456789';

let db: TestDb;
let server: Server;
let url: string;
let today: string;
let requests: { path: string; headers: Record<string, string | string[] | undefined>; body: Record<string, unknown> }[];
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Lance le script sans bloquer la boucle d'événements (le serveur local doit pouvoir répondre). */
function py(args: string[], env: Record<string, string> = {}): Promise<{ status: number | null; out: string }> {
  const base = { ...process.env };
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'DEPOT_FICHES_TOKEN', 'SUPABASE_PUBLISHABLE_KEY', 'DEPOT_FICHES_URL']) delete base[k];
  return new Promise((resolve) => {
    const child = spawn('python3', ['-I', SCRIPT, ...args], { env: { ...base, DEPOT_FICHES_URL: url, DEPOT_FICHES_TOKEN: TOKEN, SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE, ...env } });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (status) => resolve({ status, out }));
  });
}

/** Brouillon de l'exemple du kit, daté du brief D (objet seulement : l'article reste du 26/12/2026). */
function exampleDraft(D: string): string {
  const md = readFileSync(join(KIT, 'exemple-fiche.md'), 'utf8');
  const raw = /^```text\n([\s\S]*?)^```$/m.exec(md)![1];
  const file = join(mkdtempSync(join(tmpdir(), 'depot-py-')), 'brouillon.txt');
  writeFileSync(file, raw.replace(/^Objet: \[DB-article\] \d{4}-\d{2}-\d{2}/, `Objet: [DB-article] ${D}`));
  return file;
}

beforeAll(async () => {
  db = await createTestDb();
  today = (await rows<{ d: string }>(db, `select to_char((now() at time zone 'Europe/Paris')::date, 'YYYY-MM-DD') as d`))[0].d;
  await db.query(`insert into private.app_settings (key, value) values ('depot_fiches_token_sha256', $1)`, [createHash('sha256').update(TOKEN).digest('hex')]);
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', async () => {
      const send = (status: number, value: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      const fn = /^\/rest\/v1\/rpc\/(deposer_fiche|bilan_fiches)$/.exec(req.url ?? '')?.[1];
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(raw);
      } catch {
        return send(400, { message: 'JSON invalide' });
      }
      requests.push({ path: req.url ?? '', headers: req.headers, body });
      if (req.method !== 'POST' || !fn) return send(404, { message: 'route inconnue' });
      if (req.headers.apikey !== PUBLISHABLE || req.headers['content-type'] !== 'application/json') return send(401, { message: 'Invalid API key' });
      try {
        const token = req.headers['x-depot-token'];
        send(200, await rpc(db, fn, body, 'anon', typeof token === 'string' ? { 'x-depot-token': token } : {}));
      } catch (e) {
        send(400, { message: (e as Error).message });
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);
afterAll(async () => {
  await new Promise((r) => server.close(r));
  await db.close();
});
beforeEach(async () => {
  requests = [];
  await db.exec('truncate public.fiches_abonnes');
});

describe.skipIf(!python)('valider-fiche.py --deposer', () => {
  it('contrôle, puis dépose l’exemple du kit : une requête, clé publique, corps JSON attendu ; la fiche est acceptée', async () => {
    const D = addDays(today, 1);
    const r = await py([exampleDraft(D), '--date', D, '--deposer']);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/^OK : Le Monde · Budget 2027/);
    expect(r.out).toContain('réponse (HTTP 200)');
    expect(r.out).toContain('"ok": true');
    expect(requests).toHaveLength(1);
    const [q] = requests;
    expect(q.path).toBe('/rest/v1/rpc/deposer_fiche');
    expect(q.headers.authorization).toBeUndefined();
    expect(q.headers['x-depot-token']).toBe(TOKEN);
    expect(Object.keys(q.body).sort()).toEqual(['p_body', 'p_date', 'p_subject']);
    expect(q.body).toMatchObject({ p_date: D, p_subject: expect.stringMatching(new RegExp(`^\\[DB-article\\] ${D} · Le Monde · Budget 2027`)) });
    expect(String(q.body.p_body)).toMatch(/^Source: Le Monde\nTitre: /);
    expect(await rows(db, `select status from public.fiches_abonnes`)).toEqual([{ status: 'accepted' }]);
    // Deuxième dépôt du même brouillon : même ligne.
    const again = await py([exampleDraft(D), '--date', D, '--deposer']);
    expect(again.status).toBe(0);
    expect(again.out).toContain('"duplicate": true');
    expect(await rows(db, `select count(*)::int as n from public.fiches_abonnes`)).toEqual([{ n: 1 }]);
  });

  it('brouillon en erreur : rien n’est envoyé', async () => {
    const D = addDays(today, 1);
    const r = await py([exampleDraft(D), '--date', addDays(D, 1), '--deposer']);
    expect(r.status).toBe(1);
    expect(r.out).toContain('rien n’est déposé'.replace('’', "'"));
    expect(requests).toEqual([]);
  });

  it('dépôt refusé par la base (mauvais jeton, date hors fenêtre) : code 1, réponse affichée', async () => {
    const D = addDays(today, 1);
    const bad = await py([exampleDraft(D), '--date', D, '--deposer'], { DEPOT_FICHES_TOKEN: 'd'.repeat(64) });
    expect(bad.status).toBe(1);
    expect(bad.out).toContain('jeton de dépôt refusé');
    const late = addDays(today, 5);
    const out = await py([exampleDraft(late), '--date', late, '--deposer']);
    expect(out.status).toBe(1);
    expect(out.out).toContain('hors de la fenêtre');
  });

  it('variables absentes, clé secrète, mauvaise clé, URL en http hors localhost : code 2', async () => {
    const D = addDays(today, 1);
    expect((await py([exampleDraft(D), '--date', D, '--deposer'], { DEPOT_FICHES_TOKEN: '' })).out).toContain('DEPOT_FICHES_TOKEN absente');
    expect((await py([exampleDraft(D), '--date', D, '--deposer'], { SUPABASE_PUBLISHABLE_KEY: '' })).out).toContain('SUPABASE_PUBLISHABLE_KEY absente');
    const secret = await py([exampleDraft(D), '--date', D, '--deposer'], { SUPABASE_PUBLISHABLE_KEY: 'sb_secret_xyz' });
    expect(secret.status).toBe(2);
    expect(secret.out).toContain('clé secrète');
    const wrong = await py([exampleDraft(D), '--date', D, '--deposer'], { SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_autre' });
    expect(wrong.status).toBe(2);
    expect(wrong.out).toContain('HTTP 401');
    const http = await py([exampleDraft(D), '--date', D, '--deposer'], { DEPOT_FICHES_URL: 'http://exemple.fr' });
    expect(http.status).toBe(2);
    expect(http.out).toContain('https obligatoire');
    expect((await py([exampleDraft(D), '--deposer'])).status).toBe(2);
  });

  it('--bilan : compte les dépôts du jour', async () => {
    const D = addDays(today, 1);
    await py([exampleDraft(D), '--date', D, '--deposer']);
    requests = [];
    const r = await py(['--bilan', '--date', D]);
    expect(r.status, r.out).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0].path).toBe('/rest/v1/rpc/bilan_fiches');
    expect(requests[0].headers['x-depot-token']).toBe(TOKEN);
    expect(requests[0].body).toEqual({ p_date: D });
    const json = JSON.parse(r.out.slice(r.out.indexOf('{')));
    expect(json).toMatchObject({ ok: true, date: D, total: 1, accepted: 1, rejected: 0, par_langue: { fr: { économie: 1 } } });
  });

  it('l’URL du projet embarquée est celle du Daily Brief', () => {
    expect(readFileSync(SCRIPT, 'utf8')).toContain('PROJECT_URL = "https://bgpklngqcjdiphqzmtoz.supabase.co"');
  });
});
