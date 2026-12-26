import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ARTICLES_PATH } from '../../articles/config';
import { parseArticleFile } from '../../articles/article-file';
import { parseArticleText, parseSubject } from '../../articles/parse';
import { runArticles } from '../../articles/run-articles';
import { checkStat } from '../../verify/numbers';
import { checkQuote } from '../../verify/quotes';
import { loadSourceTexts } from '../../verify/sources';
import { repoPath, WHITELIST_PATH } from '../helpers';

/**
 * Kit de l'agent abonné (docs/agent-abonnes/) : l'exemple passe notre chaîne (brief:articles, R5, R6),
 * et valider-fiche.py (Python, autonome) reste d'accord avec parse.ts et run-articles.ts.
 */
const KIT = repoPath('docs/agent-abonnes');
const SCRIPT = join(KIT, 'valider-fiche.py');
const ME = 'nanigeek@gmail.com';
const python = spawnSync('python3', ['--version']).status === 0;

/** Premier bloc ```text d'un fichier .md du kit : objet (« Objet: … ») puis corps. */
function draft(file: string): { subject: string; body: string; raw: string } {
  const md = readFileSync(join(KIT, file), 'utf8');
  const raw = /^```text\n([\s\S]*?)^```$/m.exec(md)![1];
  const lines = raw.split('\n');
  return { subject: lines[0].replace(/^Objet: /, ''), body: lines.slice(1).join('\n'), raw };
}

function validate(text: string, args: string[] = []): { status: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), 'fiche-'));
  const file = join(dir, 'brouillon.txt');
  writeFileSync(file, text);
  const r = spawnSync('python3', ['-I', SCRIPT, ...args, file], { encoding: 'utf8' });
  return { status: r.status, out: r.stdout + r.stderr };
}

/** Un jour avec un seul message ; vrai si brief:articles l'écrit (ou le consigne comme bilan). */
function accepted(subject: string, text: string, date: string): boolean {
  const outDir = mkdtempSync(join(tmpdir(), 'kit-'));
  const gmail = join(outDir, date, 'articles', 'gmail');
  mkdirSync(gmail, { recursive: true });
  writeFileSync(join(gmail, 'm.json'), JSON.stringify({ id: 'm', from: ME, subject, date: 'Sun, 27 Dec 2026 04:10:00 +0100', text }));
  const configPath = join(outDir, 'articles.json');
  writeFileSync(configPath, JSON.stringify({ ...JSON.parse(readFileSync(ARTICLES_PATH, 'utf8')), enabled: true }));
  const r = runArticles({ outDir, date, configPath });
  return r.report.written.length === 1 || r.report.bilan.length === 1;
}

describe('exemple-fiche.md dans notre chaîne', () => {
  const ex = draft('exemple-fiche.md');
  const D = '2026-12-27';

  it('objet et en-tête acceptés par parse.ts ; Complet: oui', () => {
    expect(parseSubject(ex.subject)).toEqual({ date: D, bilan: false });
    const r = parseArticleText(ex.body);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.header).toMatchObject({ source: 'Le Monde', lang: 'fr', rubric: 'économie', complete: true });
  });

  it('brief:articles l’écrit ; ses citations passent R5 et ses chiffres R6 ; une citation inventée ne passe pas', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'kit-ex-'));
    const gmail = join(outDir, D, 'articles', 'gmail');
    mkdirSync(gmail, { recursive: true });
    writeFileSync(join(gmail, 'ex.json'), JSON.stringify({ id: 'ex', from: ME, subject: ex.subject, date: 'Sun, 27 Dec 2026 04:10:00 +0100', text: ex.body }));
    const configPath = join(outDir, 'articles.json');
    writeFileSync(configPath, JSON.stringify({ ...JSON.parse(readFileSync(ARTICLES_PATH, 'utf8')), enabled: true }));
    const run = runArticles({ outDir, date: D, configPath });
    expect(run.report.skipped).toEqual([]);
    expect(run.report.written).toHaveLength(1);
    const file = parseArticleFile(readFileSync(join(outDir, D, 'articles', run.report.written[0].file), 'utf8'))!;
    const texts = loadSourceTexts(join(outDir, D), undefined, { subscriberArticles: true });
    expect(texts.inSubscriberArticle(file.url)).toBe(true);
    const text = texts.textFor(file.url);
    expect(checkQuote({ text: 'Nous avons fait le choix de la crédibilité plutôt que de la facilité', speaker: 'Hélène Vasseur' }, text)).toEqual({ ok: true });
    expect(checkQuote({ text: 'La trajectoire reste fragile', speaker: 'Marc Delorme' }, text)).toEqual({ ok: true });
    for (const value of ['5,4 %', '5,9 %', '40 Md€', '1,2 %', '0,9 %']) expect(checkStat({ value }, text), value).toEqual({ ok: true });
    expect(checkStat({ value: '38 %' }, text).ok).toBe(false);
    expect(checkQuote({ text: 'Nous ne céderons jamais sur la dette', speaker: 'Hélène Vasseur' }, text).ok).toBe(false);
    // Paraphrase du résumé : hors guillemets, refusée comme citation.
    expect(checkQuote({ text: 'une hypothèse que la Cour juge optimiste', speaker: 'Marc Delorme' }, text).ok).toBe(false);
  });
});

describe.skipIf(!python)('valider-fiche.py', () => {
  it('la table des médias embarquée est celle de whitelist.json et des alias de articles.json', () => {
    const r = spawnSync('python3', ['-I', SCRIPT, '--dump-medias'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    const dump = JSON.parse(r.stdout);
    const wl = JSON.parse(readFileSync(WHITELIST_PATH, 'utf8'));
    expect(dump.domains).toEqual(wl.domains.map((d: { domain: string; outlet?: string; sameAs?: string }) => [d.domain, d.outlet ?? null, d.sameAs ?? null]));
    expect(dump.aliases).toEqual(JSON.parse(readFileSync(ARTICLES_PATH, 'utf8')).outletAliases);
  });

  it('exemple-fiche.md : OK, sans avertissement ; une autre date attendue : refusé', () => {
    const r = spawnSync('python3', ['-I', SCRIPT, join(KIT, 'exemple-fiche.md')], { encoding: 'utf8' });
    expect(r.stdout).toMatch(/^OK : Le Monde · Budget 2027/);
    expect(r.stdout).not.toContain('attention');
    expect(r.status).toBe(0);
    expect(validate(draft('exemple-fiche.md').raw, ['--date', '2026-12-28']).status).toBe(1);
  });

  it('modele-fiche.md : sections dans l’ordre attendu, seuls les champs à remplir sont signalés', () => {
    const { raw } = draft('modele-fiche.md');
    const header = 'Source: Le Monde\nTitre: T\nAuteur: A\nDate: 2026-12-26\nLangue: fr\nURL: https://www.lemonde.fr/x\nRubrique: économie\nComplet: oui\n';
    const filled = raw.replace(/^Objet:[^\n]*\n\n[\s\S]*?\n---\n/, `Objet: [DB-article] 2026-12-27 · Le Monde · T\n\n${header}---\n`);
    expect(filled).not.toBe(raw);
    const r = validate(filled);
    expect(r.status).toBe(1);
    expect(r.out).toContain('gabarit non rempli');
    expect(r.out).not.toMatch(/section (manquante|en double|vide)|désordre|guillemets hors/);
    expect(validate(raw).out).toContain('objet illisible');
  });

  it('refuse les fautes de fiche : citation longue, trop de citations, guillemets ailleurs, section absente, chiffre du résumé absent', () => {
    const base = draft('exemple-fiche.md').raw;
    const long = '« ' + Array.from({ length: 31 }, (_, i) => `mot${i}`).join(' ') + ' », a déclaré Hélène Vasseur.';
    const cases: [string, string, RegExp][] = [
      ['citation de 31 mots', base.replace(/^« Nous avons.*$/m, long), /citation de 31 mots/],
      ['quatre citations', base.replace('## Acteurs et positions', '« Une troisième citation exacte ici », dit Paul Martin.\n\n« Une quatrième citation exacte ici », dit Anne Martin.\n\n## Acteurs et positions'), /4 citations/],
      ['citations collées', base.replace('Hélène Vasseur (personnage fictif).\n\n«', 'Hélène Vasseur (personnage fictif).\n«'), /sans ligne vide/],
      ['deux citations sur une ligne', base.replace('(personnage fictif).\n\n«', '(personnage fictif). «'), /une seule citation par ligne/],
      ['citation sans orateur', base.replace(/^(« Nous avons[^»]*»).*$/m, '$1.'), /sans orateur/],
      ['guillemets dans le résumé', base.replace('une hypothèse que la Cour juge optimiste', 'une hypothèse « optimiste » selon la Cour'), /guillemets hors/],
      ['section absente', base.replace(/## Contexte\n\n[^\n]*\n\n/, ''), /section manquante : « ## Contexte »/],
      ['chiffre du résumé absent des chiffres clés', base.replace('après 5,9 % attendus', 'après 6,1 % attendus'), /nombre 61 de « ## Résumé »/],
      ['chiffre clé incomplet', base.replace(/^- 1,2 % · .*$/m, '- 1,2 % · croissance'), /chiffre clé incomplet/],
      ['Complet: non avec citations', base.replace('Complet: oui', 'Complet: non'), /Complet: non : aucune citation/],
      ['champ à remplir', base.replace('Longueur : environ 1450 mots', 'Longueur : environ <N> mots'), /gabarit non rempli/],
      ['part citée au-delà de 10 %', base.replace('environ 1450 mots', 'environ 200 mots'), /moins de 10 %/],
    ];
    for (const [name, text, re] of cases) {
      expect(text, name).not.toBe(base);
      const r = validate(text);
      expect(r.status, `${name}\n${r.out}`).toBe(1);
      expect(r.out, name).toMatch(re);
    }
  });

  it('verbe d’attribution des citations dans la langue de la fiche : said, dijo, a déclaré acceptés ; un verbe d’une autre langue est signalé (répétition du 27/12/2026)', () => {
    const base = draft('exemple-fiche.md').raw;
    const fiche = (lang: string, verb: string) =>
      base.replace('Langue: fr', `Langue: ${lang}`).replace('», a déclaré la ministre des comptes publics, Hélène Vasseur', `», ${verb} Hélène Vasseur, ministre des comptes publics,`).replace('», écrit le premier président', `», ${verb} le premier président`);
    for (const [lang, verb] of [['fr', 'a déclaré'], ['en', 'said'], ['es', 'dijo']] as const) {
      const r = validate(fiche(lang, verb));
      expect(r.status, `${lang}\n${r.out}`).toBe(0);
      expect(r.out, lang).not.toMatch(/verbe d’attribution/);
    }
    for (const [lang, verb, want] of [['en', 'a déclaré', 'said'], ['es', 'a déclaré', 'dijo'], ['en', 'dijo', 'said'], ['fr', 'said', 'a déclaré']] as const) {
      const r = validate(fiche(lang, verb));
      expect(r.status, `${lang} ${verb}\n${r.out}`).toBe(0);
      expect(r.out, `${lang} ${verb}`).toContain(`verbe d’attribution « ${verb} » dans une fiche en « ${lang} » : écrire « ${want} »`);
    }
  });

  it('article paru avant D-2 : accepté, mais signalé (fraîcheur)', () => {
    const base = draft('exemple-fiche.md').raw;
    expect(validate(base.replace('Date: 2026-12-26', 'Date: 2026-12-25')).out).not.toMatch(/avant D-2/);
    const old = validate(base.replace('Date: 2026-12-26', 'Date: 2026-12-24'));
    expect(old.status).toBe(0);
    expect(old.out).toContain('article paru le 2026-12-24, avant D-2 (2026-12-25)');
  });

  it('lignes repliées par Gmail : le script les recolle comme brief:articles et le signale', () => {
    const base = draft('exemple-fiche.md').raw;
    const wrapped = base.replace(
      '« La trajectoire reste fragile et repose sur des hypothèses de croissance optimistes », écrit le premier président de la Cour des comptes, Marc Delorme (personnage fictif), dans l\'avis cité par l\'article.',
      '« La trajectoire reste fragile et repose sur des hypothèses de croissance\noptimistes », écrit le premier président de la Cour des comptes, Marc\nDelorme (personnage fictif), dans l\'avis cité par l\'article.',
    );
    expect(wrapped).not.toBe(base);
    const r = validate(wrapped);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain('lignes repliées');
  });

  it('objet et en-tête : même verdict que brief:articles, cas par cas', () => {
    const D = '2026-11-06';
    const H = { Source: 'Le Monde', Titre: 'Le Sénat adopte le budget', Auteur: 'Claire Gatinois', Date: '2026-11-05', Langue: 'fr', URL: 'https://www.lemonde.fr/politique/article/2026/11/05/le-senat-adopte-le-budget_1.html', Rubrique: 'politique', Complet: 'oui' };
    const BODY = 'Le Sénat a adopté le budget dans la nuit.\n\n« Nous ne céderons pas sur les retraites », a déclaré la ministre.';
    const text = (h: Partial<Record<keyof typeof H, string>> = {}, body = BODY) =>
      `${Object.entries({ ...H, ...h }).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n${body}`;
    const subject = (h: Partial<typeof H> = {}) => `[DB-article] ${D} · ${h.Source ?? H.Source} · ${h.Titre ?? H.Titre}`;
    const cases: [string, string, string][] = [
      ['valide', subject(), text()],
      ['Complet: non', subject(), text({ Complet: 'non' })],
      ['Europresse', subject({ Source: 'Les Échos (via Europresse)' }), text({ Source: 'Les Échos (via Europresse)', URL: 'europresse' })],
      ['lien Europresse', subject({ Source: 'Les Échos (via Europresse)' }), text({ Source: 'Les Échos (via Europresse)', URL: 'https://nouveau.europresse.com/Document/View?docName=x' })],
      ['alias', subject({ Source: 'New York Times' }), text({ Source: 'New York Times', Langue: 'en', URL: 'https://www.nytimes.com/2026/11/05/us/x.html' })],
      ['majuscules', subject(), text({ Rubrique: 'Économie', Langue: 'FR', Complet: 'OUI' })],
      ['CRLF et lignes vides', subject(), `\r\n\r\n${text().replace(/\n/g, '\r\n')}\r\n\r\n`],
      ['BOM', subject(), `\uFEFF${text()}`],
      ['e-sidoc', subject({ Source: 'Le Point (via e-sidoc)' }), text({ Source: 'Le Point (via e-sidoc)', URL: 'e-sidoc' })],
      ['esidoc', subject({ Source: 'Le Point (via esidoc)' }), text({ Source: 'Le Point (via esidoc)', URL: 'esidoc' })],
      ['Cafeyn', subject({ Source: 'Télérama (via Cafeyn)' }), text({ Source: 'Télérama (via Cafeyn)', URL: 'cafeyn', Rubrique: 'culture' })],
      ['lien Cafeyn', subject({ Source: 'Télérama (via Cafeyn)' }), text({ Source: 'Télérama (via Cafeyn)', URL: 'https://www.cafeyn.co/fr/publication/telerama/1' })],
      ['lien e-sidoc', subject({ Source: 'Le Point (via e-sidoc)' }), text({ Source: 'Le Point (via e-sidoc)', URL: 'https://0751234a.esidoc.fr/document/id_1' })],
      ['canal incohérent', subject({ Source: 'Le Point (via Europresse)' }), text({ Source: 'Le Point (via Europresse)', URL: 'cafeyn' })],
      ['cafeyn sans canal', subject(), text({ URL: 'cafeyn' })],
      ['lien Cafeyn sans canal', subject(), text({ URL: 'https://www.cafeyn.co/fr/x' })],
      ['Eureka', subject({ Source: 'Le Point (via Eureka)' }), text({ Source: 'Le Point (via Eureka)', URL: 'eureka' })],
      ['entreprise', subject(), text({ Rubrique: 'entreprise' })],
      ['hors liste avec URL', subject({ Source: "Le Courrier de l'Atlas (via Europresse)" }), text({ Source: "Le Courrier de l'Atlas (via Europresse)", URL: 'https://www.lecourrierdelatlas.com/x' })],
      ['hors liste espagnol', subject({ Source: 'Gaceta Lejana' }), text({ Source: 'Gaceta Lejana', Langue: 'es', URL: 'https://www.gacetalejana.com.ar/y' })],
      ['hors liste sans URL', subject({ Source: 'Gazette X (via Cafeyn)' }), text({ Source: 'Gazette X (via Cafeyn)', URL: 'cafeyn' })],
      ['nouveau média de la liste', subject({ Source: 'Mediapart' }), text({ Source: 'Mediapart', URL: 'https://www.mediapart.fr/journal/x' })],
      ['bilan', `[DB-article] ${D} · bilan`, '3 fiches envoyées.'],
      ['média inconnu', subject({ Source: 'La Gazette de Nulle Part (via Europresse)' }), text({ Source: 'La Gazette de Nulle Part (via Europresse)', URL: 'europresse' })],
      ['URL d’un autre média', subject(), text({ URL: 'https://www.lefigaro.fr/politique/x' })],
      ['URL d’un autre média hors liste', subject(), text({ URL: 'https://evil.example/x' })],
      ['europresse hors Europresse', subject(), text({ URL: 'europresse' })],
      ['http', subject(), text({ URL: 'http://www.lemonde.fr/x' })],
      ['clé inconnue', subject(), `Commentaire: x\n${text()}`],
      ['clé en double', subject(), `Source: Le Monde\n${text()}`],
      ['clé vide', subject(), text({ Auteur: '' })],
      ['espace avant les deux-points', subject(), text().replace('Source: ', 'Source : ')],
      ['séparateur absent', subject(), text().replace('\n---\n', '\n')],
      ['texte vide', subject(), text({}, '\n\n')],
      ['salutation avant l’en-tête', subject(), `Bonjour,\n${text()}`],
      ['date illisible', subject(), text({ Date: '05/11/2026' })],
      ['date impossible', subject(), text({ Date: '2026-02-30' })],
      ['article après le brief', subject(), text({ Date: '2026-11-07' })],
      ['langue', subject(), text({ Langue: 'de' })],
      ['rubrique hors liste', subject(), text({ Rubrique: 'entreprises' })],
      ['Complet', subject(), text({ Complet: 'peut-être' })],
      ['texte trop long', subject(), text({}, 'x'.repeat(60_001))],
      ['objet sans préfixe', 'Le Sénat adopte le budget', text()],
      ['objet sans titre', `[DB-article] ${D} · Le Monde`, text()],
      ['objet d’une autre date', `[DB-article] 2026-11-05 · Le Monde · X`, text()],
      ['objet en réponse', `Re: ${subject()}`, text()],
    ];
    for (const [name, subj, body] of cases) {
      const ts = accepted(subj, body, D);
      const py = validate(`Objet: ${subj}\n${body}`, ['--entete-seulement', '--date', D]);
      expect(py.status === 0, `${name} (TS ${ts ? 'accepté' : 'refusé'})\n${py.out}`).toBe(ts);
    }
    // Les cas valides sont bien acceptés des deux côtés.
    expect(accepted(subject(), text(), D)).toBe(true);
  });
});

describe('PROMPT-agent-abonnes.md', () => {
  const prompt = readFileSync(join(KIT, 'PROMPT-agent-abonnes.md'), 'utf8');

  it('le portail de l’école s’appelle e-sidoc (jamais « Eureka ») dans tout le kit et les guides', () => {
    for (const f of readdirSync(KIT)) expect(readFileSync(join(KIT, f), 'utf8'), f).not.toMatch(/Eureka/i);
    for (const f of ['docs/setup-articles.md', 'pipeline/editorial/PROMPT.md', 'ROUTINE.md', 'pipeline/config/articles.json']) expect(readFileSync(repoPath(f), 'utf8'), f).not.toMatch(/Eureka/i);
  });

  it('chaque nom de média du §9 est reconnu par brief:articles', async () => {
    const { resolveOutlet } = await import('../../articles/parse');
    const { loadWhitelist } = await import('../../lib/whitelist');
    const wl = loadWhitelist(WHITELIST_PATH);
    const aliases = JSON.parse(readFileSync(ARTICLES_PATH, 'utf8')).outletAliases;
    const section = prompt.split('## 9.')[1].split('## 10.')[0];
    const names = [...section.matchAll(/^- \*\*[^*]+\*\* : (.+)$/gm)].flatMap((m) => [...m[1].matchAll(/`([^`]+)`/g)].map((n) => n[1]));
    expect(names.length).toBeGreaterThan(40);
    for (const n of names) {
      expect(resolveOutlet(n, wl, aliases), n).not.toBeNull();
      for (const via of ['Europresse', 'e-sidoc', 'Cafeyn']) expect(resolveOutlet(`${n} (via ${via})`, wl, aliases), `${n} (via ${via})`).not.toBeNull();
    }
    expect(names.length).toBeGreaterThan(150);
  });

  it('reprend les plafonds de articles.json (par rubrique et par édition, garde du jour), l’horaire et les onze sections du script', () => {
    const c = JSON.parse(readFileSync(ARTICLES_PATH, 'utf8'));
    expect(prompt).toContain(`**au plus ${c.maxPerRubric} fiches par rubrique et par édition**`);
    expect(prompt).toContain(`**${c.maxPerDay} fiches par jour**`);
    expect(prompt).not.toMatch(/au plus 15 fiches par jour|au plus 8 venant/);
    for (const k of ['Europresse', 'e-sidoc', 'Cafeyn']) expect(prompt, k).toContain(k);
    for (const r of ['politique', 'international', 'économie', 'entreprise', 'droit', 'tech', 'environnement', 'culture', 'sport']) expect(prompt, r).toContain(`\`${r}\``);
    expect(prompt).toContain(c.sender);
    expect(prompt).toContain('05:13');
    const script = readFileSync(SCRIPT, 'utf8');
    const sections = /SECTIONS = \[([\s\S]*?)\]/.exec(script)![1].match(/"([^"]+)"/g)!.map((s) => s.slice(1, -1));
    expect(sections).toHaveLength(11);
    const block = prompt.split('### 7.2 Corps')[1].split('## 8.')[0];
    expect([...block.matchAll(/^## (.+)$/gm)].map((m) => m[1])).toEqual(sections);
  });
});
