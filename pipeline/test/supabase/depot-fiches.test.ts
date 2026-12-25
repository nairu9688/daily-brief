import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ALLOWED_EMAIL, asRole, createTestDb, rows, rpc, type Role, type TestDb } from './pg';

/**
 * Dépôt des fiches abonnés (supabase/migrations/0006_depot_fiches.sql) : l'agent externe n'a que la clé
 * publique (rôle anon) et un jeton de dépôt ; seules deposer_fiche et bilan_fiches lui sont ouvertes.
 */
const TOKEN = 'a'.repeat(16) + '0123456789abcdef0123456789abcdef' + 'b'.repeat(16);
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

let db: TestDb;
let today: string;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const HEADER = {
  Source: 'Le Monde',
  Titre: 'Le Sénat adopte le budget',
  Auteur: 'Claire Gatinois',
  Date: '2026-11-05',
  Langue: 'fr',
  URL: 'https://www.lemonde.fr/politique/article/2026/11/05/le-senat-adopte-le-budget_1.html',
  Rubrique: 'politique',
  Complet: 'oui',
};
type Header = Partial<Record<keyof typeof HEADER, string | undefined>>;

function fiche(h: Header = {}, text = '## Lecture\n\nType de papier : analyse.\n\n## Résumé\n\nLe Sénat a adopté le budget.'): string {
  const all = { ...HEADER, ...h };
  return `${Object.entries(all)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n')}\n---\n${text}`;
}

type Depot = { ok: boolean; id: string | null; status?: string; duplicate?: boolean; errors: string[] };

function deposer(args: { token?: string | null; date?: string; subject?: string; body?: string; header?: Header }, role: Role = 'anon'): Promise<Depot> {
  const date = args.date ?? today;
  const header = { Date: date, ...args.header };
  const all = { ...HEADER, ...header };
  return rpc<Depot>(
    db,
    'deposer_fiche',
    {
      p_token: args.token === undefined ? TOKEN : args.token,
      p_date: date,
      p_subject: args.subject ?? `[DB-article] ${date} · ${all.Source} · ${all.Titre}`,
      p_body: args.body ?? fiche(header),
    },
    role,
  );
}

const setHash = (value: string) => db.query(`insert into private.app_settings (key, value) values ('depot_fiches_token_sha256', $1) on conflict (key) do update set value = excluded.value`, [value]);
const count = async () => (await rows<{ n: number }>(db, 'select count(*)::int as n from public.fiches_abonnes'))[0].n;

beforeAll(async () => {
  db = await createTestDb();
  today = (await rows<{ d: string }>(db, `select to_char((now() at time zone 'Europe/Paris')::date, 'YYYY-MM-DD') as d`))[0].d;
}, 60_000);
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.exec('truncate public.fiches_abonnes');
  await setHash(sha(TOKEN));
});

describe('deposer_fiche : jeton', () => {
  it('bon jeton : la fiche est acceptée et rangée telle quelle', async () => {
    const body = fiche({ Date: today });
    const r = await deposer({ body });
    expect(r).toMatchObject({ ok: true, status: 'accepted', duplicate: false, errors: [] });
    expect(r.id).toMatch(/^[0-9a-f-]{36}$/);
    const [row] = await rows<{ date: string; subject: string; body: string; sha256: string; status: string; errors: unknown }>(
      db,
      `select to_char(date, 'YYYY-MM-DD') as date, subject, body, sha256, status, errors from public.fiches_abonnes`,
    );
    expect(row).toEqual({ date: today, subject: `[DB-article] ${today} · Le Monde · Le Sénat adopte le budget`, body, sha256: sha(body), status: 'accepted', errors: [] });
  });

  it('le rôle authenticated (et la clé service) peut aussi déposer', async () => {
    expect((await deposer({}, { email: ALLOWED_EMAIL })).ok).toBe(true);
    expect((await deposer({ header: { Titre: 'Autre' } }, 'service_role')).ok).toBe(true);
  });

  it('mauvais jeton, jeton vide ou absent : refusé, rien n’est écrit', async () => {
    for (const token of ['x'.repeat(64), TOKEN + ' ', TOKEN.toUpperCase(), '', null]) {
      expect(await deposer({ token })).toEqual({ ok: false, id: null, errors: ['jeton de dépôt refusé'] });
    }
    expect(await count()).toBe(0);
  });

  it('empreinte absente, vide ou mal formée : tout est refusé, même le bon jeton', async () => {
    for (const value of ['', '   ', 'pas-une-empreinte', sha(TOKEN).slice(0, 63)]) {
      await setHash(value);
      expect((await deposer({})).errors).toEqual(['jeton de dépôt refusé']);
    }
    await db.exec(`delete from private.app_settings where key = 'depot_fiches_token_sha256'`);
    expect((await deposer({})).errors).toEqual(['jeton de dépôt refusé']);
    expect(await count()).toBe(0);
  });

  it('l’empreinte est comparée sans casse ni espaces autour', async () => {
    await setHash(`  ${sha(TOKEN).toUpperCase()} `);
    expect((await deposer({})).ok).toBe(true);
  });

  it('un jeton trop court (moins de 32 caractères) est refusé même si son empreinte est stockée', async () => {
    await setHash(sha('court'));
    expect((await deposer({ token: 'court' })).ok).toBe(false);
  });
});

describe('deposer_fiche : contrôles', () => {
  it('doublon : le même corps deux fois donne la même ligne (idempotent)', async () => {
    const a = await deposer({});
    const b = await deposer({});
    expect(b).toMatchObject({ ok: true, id: a.id, duplicate: true });
    expect(await count()).toBe(1);
  });

  it('corps trop long (plus de 60 000 caractères) ou objet trop long (plus de 300) : refusé, rien n’est écrit', async () => {
    const big = await deposer({ body: fiche({ Date: today }, 'x'.repeat(60_001)) });
    expect(big.ok).toBe(false);
    expect(big.errors[0]).toMatch(/corps trop long/);
    const long = await deposer({ subject: `[DB-article] ${today} · Le Monde · ${'t'.repeat(300)}` });
    expect(long.errors[0]).toMatch(/objet trop long/);
    expect(await count()).toBe(0);
  });

  it('corps de 60 000 caractères exactement : accepté', async () => {
    const head = fiche({ Date: today }, '');
    expect((await deposer({ body: head + 'x'.repeat(60_000 - head.length) })).ok).toBe(true);
  });

  it('objet mal formé ou d’une autre date : rangé « rejected » avec la raison', async () => {
    const cases: [string, RegExp][] = [
      [`Re: [DB-article] ${today} · Le Monde · Titre`, /objet illisible/],
      [`[DB-article] ${today} · Le Monde`, /<Source> · <Titre>/],
      [`[DB-article] ${addDays(today, -1)} · Le Monde · Titre`, /objet daté du/],
      [`[DB-article] ${today} · bilan`, /bilan_fiches/],
    ];
    for (const [subject, re] of cases) {
      const r = await deposer({ subject, header: { Titre: subject } });
      expect(r.ok, subject).toBe(false);
      expect(r.status).toBe('rejected');
      expect(r.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(r.errors.join(' ; ')).toMatch(re);
    }
    expect(await rows(db, `select distinct status from public.fiches_abonnes`)).toEqual([{ status: 'rejected' }]);
  });

  it('en-tête incomplet ou faux : rejeté avec la raison', async () => {
    const cases: [string, RegExp][] = [
      [fiche({ Date: today, Auteur: undefined }), /clé absente ou vide : Auteur/],
      [fiche({ Date: today }, '').replace('\n---\n', ''), /séparateur --- absent/],
      [fiche({ Date: today }, ''), /texte vide/],
      [`Bonjour\n${fiche({ Date: today })}`, /ligne d’en-tête illisible/],
      [fiche({ Date: today }).replace('Auteur:', 'Signature:'), /clé inconnue : Signature/],
      [fiche({ Date: today }).replace('Titre:', 'Titre: x\nTitre:'), /clé en double : Titre/],
      [fiche({ Date: today, Langue: 'de' }), /Langue « de »/],
      [fiche({ Date: today, Rubrique: 'météo' }), /Rubrique « météo »/],
      [fiche({ Date: today, Complet: 'peut-être' }), /Complet « peut-être »/],
      [fiche({ Date: today, URL: 'http://www.lemonde.fr/a' }), /URL « http:/],
      [fiche({ Date: '2026-02-30' }), /Date « 2026-02-30 »/],
      [fiche({ Date: addDays(today, 1) }), /après le brief/],
    ];
    for (const [body, re] of cases) {
      const r = await deposer({ body });
      expect(r.ok, body.slice(0, 120)).toBe(false);
      expect(r.errors.join(' ; '), body.slice(0, 120)).toMatch(re);
    }
  });

  it('valeurs acceptées comme dans parse.ts : casse libre, accès sans URL, CRLF, lignes vides de tête', async () => {
    const ok = [
      fiche({ Date: today, Rubrique: 'Économie', Langue: 'FR', Complet: 'Non' }),
      fiche({ Date: today, Source: 'Les Échos (via Europresse)', URL: 'europresse', Titre: 'A' }),
      fiche({ Date: today, URL: 'esidoc', Titre: 'B' }),
      `\n\n${fiche({ Date: today, Titre: 'C' })}`.replace(/\n/g, '\r\n'),
    ];
    for (const body of ok) expect(await deposer({ body }), body.slice(0, 80)).toMatchObject({ ok: true, errors: [] });
  });

  it('date hors de la fenêtre [aujourd’hui − 1, aujourd’hui + 2] (Paris) : refusé, rien n’est écrit', async () => {
    for (const d of [addDays(today, -2), addDays(today, 3), '2026-01-01']) {
      const r = await deposer({ date: d });
      expect(r.ok).toBe(false);
      expect(r.errors[0]).toMatch(/hors de la fenêtre/);
    }
    expect(await count()).toBe(0);
    for (const d of [addDays(today, -1), today, addDays(today, 2)]) expect((await deposer({ date: d })).ok, d).toBe(true);
  });

  it('arguments manquants : refusé', async () => {
    const r = await rpc<Depot>(db, 'deposer_fiche', { p_token: TOKEN, p_date: today, p_subject: null, p_body: 'x' }, 'anon');
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/obligatoires/);
  });

  it('plafond de 300 lignes par date : la 301e est refusée, un doublon passe encore', async () => {
    await db.query(
      `insert into public.fiches_abonnes (date, subject, body, sha256, status)
       select $1::date, 's', 'b' || g, encode(sha256(convert_to('b' || g, 'UTF8')), 'hex'), 'accepted' from generate_series(1, 299) g`,
      [today],
    );
    const last = await deposer({});
    expect(last.ok).toBe(true);
    const over = await deposer({ header: { Titre: 'Une de trop' } });
    expect(over).toMatchObject({ ok: false, id: null });
    expect(over.errors[0]).toMatch(/plafond/);
    expect((await deposer({})).ok).toBe(true);
    // Une autre date a son propre plafond.
    expect((await deposer({ date: addDays(today, 1) })).ok).toBe(true);
    expect(await count()).toBe(301);
  });
});

describe('bilan_fiches', () => {
  it('compte les fiches du jour, par langue et par rubrique, et liste les refus', async () => {
    await deposer({});
    await deposer({ header: { Titre: 'Deux', Rubrique: 'économie' } });
    await deposer({ header: { Titre: 'Three', Langue: 'en', Rubrique: 'international', Source: 'BBC News', URL: 'https://www.bbc.com/news/a' } });
    await deposer({ subject: `[DB-article] ${today} · Le Monde`, header: { Titre: 'Refusée' } });
    await deposer({ date: addDays(today, 1) });
    const b = await rpc<Record<string, unknown>>(db, 'bilan_fiches', { p_token: TOKEN, p_date: today }, 'anon');
    expect(b).toMatchObject({
      ok: true,
      date: today,
      total: 4,
      accepted: 3,
      rejected: 1,
      plafond: 300,
      par_langue: { fr: { politique: 1, économie: 1 }, en: { international: 1 } },
    });
    expect(b.refus).toEqual([{ id: expect.any(String), subject: `[DB-article] ${today} · Le Monde`, errors: [expect.stringMatching(/<Source> · <Titre>/)] }]);
  });

  it('mauvais jeton : refusé, aucun chiffre', async () => {
    await deposer({});
    expect(await rpc(db, 'bilan_fiches', { p_token: 'x'.repeat(64), p_date: today }, 'anon')).toEqual({ ok: false, errors: ['jeton de dépôt refusé'] });
  });

  it('jour sans fiche : zéro partout', async () => {
    expect(await rpc(db, 'bilan_fiches', { p_token: TOKEN, p_date: today }, 'anon')).toMatchObject({ ok: true, total: 0, accepted: 0, rejected: 0, par_langue: {}, refus: [] });
  });
});

describe('fiches_du_jour (pipeline, clé service)', () => {
  it('rend les fiches acceptées d’une date, par ordre de réception, page par page, et compte les refus', async () => {
    for (let i = 1; i <= 5; i++) await deposer({ header: { Titre: `T${i}` } });
    await deposer({ subject: 'mauvais' });
    const p1 = await rpc<{ fiches: { id: string; subject: string; body: string; received_at: string }[]; rejected: number }>(db, 'fiches_du_jour', { p_date: today, p_offset: 0, p_limit: 3 });
    const p2 = await rpc<{ fiches: { subject: string }[]; rejected: number }>(db, 'fiches_du_jour', { p_date: today, p_offset: 3, p_limit: 3 });
    expect(p1.fiches.map((f) => f.subject.split(' · ').pop())).toEqual(['T1', 'T2', 'T3']);
    expect(p2.fiches.map((f) => f.subject.split(' · ').pop())).toEqual(['T4', 'T5']);
    expect(p1.rejected).toBe(1);
    expect(Object.keys(p1.fiches[0]).sort()).toEqual(['body', 'id', 'received_at', 'subject']);
  });

  it('n’est pas exécutable par anon ni authenticated', async () => {
    await expect(rpc(db, 'fiches_du_jour', { p_date: today, p_offset: 0, p_limit: 3 }, 'anon')).rejects.toThrow(/permission denied/);
    await expect(rpc(db, 'fiches_du_jour', { p_date: today, p_offset: 0, p_limit: 3 }, { email: ALLOWED_EMAIL })).rejects.toThrow(/permission denied/);
  });
});

describe('fiches_abonnes reste privée', () => {
  it('anon et authenticated ne lisent, n’insèrent, ne modifient ni ne suppriment rien', async () => {
    await deposer({});
    for (const role of ['anon', { email: ALLOWED_EMAIL }, { email: 'intrus@exemple.fr' }] as Role[]) {
      const run = (sql: string) => asRole(db, role, (tx) => tx.query(sql));
      await expect(run('select * from public.fiches_abonnes')).rejects.toThrow(/permission denied/);
      await expect(run(`insert into public.fiches_abonnes (date, subject, body, sha256, status) values (current_date, 's', 'b', '${sha('b')}', 'accepted')`)).rejects.toThrow(/permission denied/);
      await expect(run(`update public.fiches_abonnes set status = 'rejected'`)).rejects.toThrow(/permission denied/);
      await expect(run('delete from public.fiches_abonnes')).rejects.toThrow(/permission denied/);
    }
    expect(await count()).toBe(1);
  });

  it('aucun droit de table ni politique pour anon ou authenticated ; les lectures publiques de 0005 ne la couvrent pas', async () => {
    expect(
      await rows(db, `select grantee, privilege_type from information_schema.role_table_grants where table_schema = 'public' and table_name = 'fiches_abonnes' and grantee in ('anon', 'authenticated', 'PUBLIC')`),
    ).toEqual([]);
    expect(await rows(db, `select policyname from pg_policies where schemaname = 'public' and tablename = 'fiches_abonnes'`)).toEqual([]);
    expect(await rows(db, `select relrowsecurity from pg_class where oid = 'public.fiches_abonnes'::regclass`)).toEqual([{ relrowsecurity: true }]);
  });

  it('la clé service lit tout', async () => {
    await deposer({});
    expect((await asRole(db, 'service_role', (tx) => tx.query('select id from public.fiches_abonnes'))).rows).toHaveLength(1);
  });

  it('les fonctions privées (jeton, contrôles) ne sont pas exécutables par anon', async () => {
    await expect(asRole(db, 'anon', (tx) => tx.query(`select private.depot_token_ok('x')`))).rejects.toThrow(/permission denied/);
    await expect(asRole(db, 'anon', (tx) => tx.query(`select private.fiche_errors(current_date, 's', 'b')`))).rejects.toThrow(/permission denied/);
    await expect(asRole(db, 'anon', (tx) => tx.query(`select * from private.app_settings`))).rejects.toThrow(/permission denied/);
  });
});

describe('private.fiche_errors suit parse.ts (verdict de l’objet et de l’en-tête)', () => {
  it('accepte exactement ce que parseSubject et parseArticleText acceptent', async () => {
    const D = '2026-11-06';
    const H = { ...HEADER, Date: '2026-11-05' };
    const text = (h: Header = {}, body = 'Le Sénat a adopté le budget.') =>
      `${Object.entries({ ...H, ...h })
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => `${k}: ${v}`)
        .join('\n')}\n---\n${body}`;
    const subject = `[DB-article] ${D} · Le Monde · Le Sénat adopte le budget`;
    const cases: [string, string, string][] = [
      ['valide', subject, text()],
      ['majuscules', subject, text({ Rubrique: 'Économie', Langue: 'FR', Complet: 'OUI' })],
      ['CRLF et lignes vides', subject, `\r\n\r\n${text().replace(/\n/g, '\r\n')}\r\n\r\n`],
      ['europresse', subject, text({ URL: 'europresse' })],
      ['e-sidoc', subject, text({ URL: 'e-sidoc' })],
      ['esidoc', subject, text({ URL: 'esidoc' })],
      ['cafeyn', subject, text({ URL: 'Cafeyn' })],
      ['eureka', subject, text({ URL: 'eureka' })],
      ['http', subject, text({ URL: 'http://www.lemonde.fr/x' })],
      ['URL sans domaine', subject, text({ URL: 'https://' })],
      ['espaces en fin de valeur', subject, text({ Titre: 'Le Sénat adopte le budget   ' })],
      ['clé inconnue', subject, `Commentaire: x\n${text()}`],
      ['clé en double', subject, `Source: Le Monde\n${text()}`],
      ['clé vide', subject, text({ Auteur: '' })],
      ['clé absente', subject, text({ Auteur: undefined })],
      ['espace avant les deux-points', subject, text().replace('Source: ', 'Source : ')],
      ['séparateur absent', subject, text({}, '').replace('\n---\n', '')],
      ['séparateur indenté', subject, text().replace('\n---\n', '\n  ---  \n')],
      ['texte vide', subject, text({}, '\n\n')],
      ['salutation', subject, `Bonjour,\n${text()}`],
      ['date illisible', subject, text({ Date: '05/11/2026' })],
      ['date impossible', subject, text({ Date: '2026-02-30' })],
      ['article après le brief', subject, text({ Date: '2026-11-07' })],
      ['article du jour du brief', subject, text({ Date: D })],
      ['langue', subject, text({ Langue: 'de' })],
      ['rubrique hors liste', subject, text({ Rubrique: 'entreprises' })],
      ['Complet', subject, text({ Complet: 'peut-être' })],
      ['objet sans préfixe', 'Le Sénat adopte le budget', text()],
      ['objet sans titre', `[DB-article] ${D} · Le Monde`, text()],
      ['objet à partie vide', `[DB-article] ${D} · Le Monde ·  `, text()],
      ['objet d’une autre date', `[DB-article] 2026-11-05 · Le Monde · X`, text()],
      ['objet en réponse', `Re: ${subject}`, text()],
      ['objet avec espaces autour', `  ${subject} `, text()],
      ['bilan', `[DB-article] ${D} · bilan`, text()],
      ['BOM', subject, `\uFEFF${text()}`],
      ['tabulation après les deux-points', subject, text().replace('Titre: ', 'Titre:\t')],
    ];
    const { parseArticleText, parseSubject } = await import('../../articles/parse');
    for (const [name, subj, body] of cases) {
      const s = parseSubject(subj);
      const t = parseArticleText(body);
      const ts = s !== null && s.date === D && !s.bilan && t.ok && t.header.date <= D;
      const sql = (await rows<{ e: string[] }>(db, 'select private.fiche_errors($1::date, $2, $3) as e', [D, subj, body]))[0].e;
      expect(sql.length === 0, `${name} : TS ${ts ? 'accepte' : 'refuse'}, SQL ${JSON.stringify(sql)}`).toBe(ts);
    }
  });
});

/**
 * Jeton dans l'en-tête HTTP X-Depot-Token (supabase/migrations/0007_jeton_entete.sql). PostgREST range les
 * en-têtes de la requête dans le réglage request.headers (JSON, noms en minuscules) : on le simule dans la
 * transaction. L'en-tête l'emporte sur p_token ; absent ou vide, p_token sert de secours.
 */
describe('jeton en en-tête X-Depot-Token (0007)', () => {
  /** Appel nommé sous anon, avec request.headers posé (texte brut) ; les arguments absents sont omis. */
  async function call<T>(fn: 'deposer_fiche' | 'bilan_fiches', args: Record<string, string | null>, headers: string | null): Promise<T> {
    const names = Object.keys(args);
    const sql = `select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as result`;
    return asRole(db, 'anon', async (tx) => {
      if (headers !== null) await tx.query(`select set_config('request.headers', $1, true)`, [headers]);
      return (await tx.query<{ result: T }>(sql, names.map((n) => args[n]))).rows[0].result;
    });
  }
  const hdr = (token: string) => JSON.stringify({ apikey: 'sb_publishable_x', 'content-type': 'application/json', 'x-depot-token': token });
  const ficheArgs = (titre: string) => ({ p_date: today, p_subject: `[DB-article] ${today} · Le Monde · ${titre}`, p_body: fiche({ Date: today, Titre: titre }) });
  const REFUS = { ok: false, id: null, errors: ['jeton de dépôt refusé'] };

  it('bon jeton dans l’en-tête, sans p_token (arguments nommés) : accepté', async () => {
    const r = await call<Depot>('deposer_fiche', ficheArgs('Entête'), hdr(TOKEN));
    expect(r).toMatchObject({ ok: true, status: 'accepted', errors: [] });
    expect(await count()).toBe(1);
  });

  it('espaces autour du jeton d’en-tête retirés ; p_token: null explicite accepté aussi', async () => {
    expect((await call<Depot>('deposer_fiche', { p_token: null, ...ficheArgs('Espaces') }, hdr(`  ${TOKEN} `))).ok).toBe(true);
  });

  it('en-tête présent et faux, p_token bon : refusé (l’en-tête l’emporte)', async () => {
    expect(await call<Depot>('deposer_fiche', { p_token: TOKEN, ...ficheArgs('Faux') }, hdr('x'.repeat(64)))).toEqual(REFUS);
    expect(await count()).toBe(0);
  });

  it('en-tête vide ou blanc, bon p_token : accepté (secours)', async () => {
    expect((await call<Depot>('deposer_fiche', { p_token: TOKEN, ...ficheArgs('Vide') }, hdr(''))).ok).toBe(true);
    expect((await call<Depot>('deposer_fiche', { p_token: TOKEN, ...ficheArgs('Blanc') }, hdr('   '))).ok).toBe(true);
  });

  it('ni en-tête ni p_token : refusé', async () => {
    expect(await call<Depot>('deposer_fiche', ficheArgs('Rien'), null)).toEqual(REFUS);
    expect(await call<Depot>('deposer_fiche', ficheArgs('Autres en-têtes'), JSON.stringify({ apikey: 'k' }))).toEqual(REFUS);
    expect(await count()).toBe(0);
  });

  it('request.headers illisible (JSON invalide, vide, scalaire, tableau) : retombe sur p_token, sans erreur', async () => {
    for (const raw of ['{pas du json', '', '   ', '"chaîne"', '42', '["x-depot-token"]', '{"x-depot-token": null}']) {
      expect((await call<Depot>('deposer_fiche', { p_token: TOKEN, ...ficheArgs(`Illisible ${raw}`) }, raw)).ok, raw).toBe(true);
      expect(await call<Depot>('deposer_fiche', ficheArgs(`Illisible sans jeton ${raw}`), raw), raw).toEqual(REFUS);
    }
  });

  it('arguments manquants avec le bon en-tête : même message qu’avant', async () => {
    expect(await call<Depot>('deposer_fiche', { p_date: today }, hdr(TOKEN))).toEqual({ ok: false, id: null, errors: ['p_date, p_subject et p_body sont obligatoires'] });
  });

  it('bilan_fiches avec le jeton dans l’en-tête', async () => {
    await call<Depot>('deposer_fiche', ficheArgs('Pour le bilan'), hdr(TOKEN));
    expect(await call('bilan_fiches', { p_date: today }, hdr(TOKEN))).toMatchObject({ ok: true, date: today, total: 1, accepted: 1, rejected: 0 });
    expect(await call('bilan_fiches', { p_token: TOKEN, p_date: today }, hdr('x'.repeat(64)))).toEqual({ ok: false, errors: ['jeton de dépôt refusé'] });
    expect(await call('bilan_fiches', { p_date: today }, null)).toEqual({ ok: false, errors: ['jeton de dépôt refusé'] });
  });

  it('signatures inchangées, sans surcharge ; tous les paramètres ont un défaut ; l’aide privée n’est pas ouverte à anon', async () => {
    expect(
      await rows(
        db,
        `select p.proname, pg_get_function_identity_arguments(p.oid) as args, p.pronargdefaults as defaults from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname in ('deposer_fiche', 'bilan_fiches') order by 1`,
      ),
    ).toEqual([
      { proname: 'bilan_fiches', args: 'p_token text, p_date date', defaults: 2 },
      { proname: 'deposer_fiche', args: 'p_token text, p_date date, p_subject text, p_body text', defaults: 4 },
    ]);
    await expect(asRole(db, 'anon', (tx) => tx.query(`select private.depot_token_from_request('x')`))).rejects.toThrow(/permission denied/);
    expect(
      await rows(
        db,
        `select has_function_privilege('authenticated', 'private.depot_token_from_request(text)', 'execute') as auth, has_function_privilege('service_role', 'private.depot_token_from_request(text)', 'execute') as svc`,
      ),
    ).toEqual([{ auth: false, svc: true }]);
  });
});
