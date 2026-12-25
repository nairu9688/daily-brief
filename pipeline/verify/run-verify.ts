import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ContextSchema, IsoDateSchema, LANGS, parseEdition, RawCollectionSchema, type Lang, type OpenThread } from '@daily-brief/schema';
import { articlesSwitch } from '../articles/config';
import { loadWhitelist } from '../lib/whitelist';
import type { DiversitySummary } from './diversity';
import { exitCodeFor, type Issue } from './issues';
import { parseProgrammeSubjects } from './prepa';
import { buildSourceTexts, defaultScope, loadSourceTexts, loadSubscriberArticles, type SourceTexts } from './sources';
import { verifyEdition } from './verify-edition';

export type RunVerifyOptions = {
  outDir: string;
  date: string;
  whitelistPath: string;
  programmePath: string;
  /** Configuration des articles abonnés (interrupteur) ; par défaut, pipeline/config/articles.json. */
  articlesConfigPath?: string;
  /** Mode des sources (en mode abonnés, les fiches sont toujours lues) ; par défaut, pipeline/config/sources.json. */
  sourcesPath?: string;
};

export type RunVerifyResult = {
  issues: Issue[];
  exitCode: 0 | 1 | 2;
  written: string[];
  /** Par édition : écrite ou non, et bilan R3 (médias) de l'édition corrigée. */
  editions: { lang: Lang; written: boolean; diversity?: DiversitySummary }[];
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Contrôle `out/<date>/{fr,en,es}.json` et écrit `{lang}.verified.json` et `verify-report.json`.
 * Le contexte (`context.json`), la collecte (`raw.json`) et les newsletters sont facultatifs,
 * mais un fichier présent et illisible est une erreur (code 2) : on se rabat alors sur le contexte
 * vide, ce qui est prudent, car sans texte source toutes les citations et tous les chiffres sont retirés.
 */
export function runVerify(opts: RunVerifyOptions): RunVerifyResult {
  const dateCheck = IsoDateSchema.safeParse(opts.date);
  if (!dateCheck.success) {
    return {
      issues: [{ rule: 'SCHEMA', level: 'error', message: `date incorrecte : « ${opts.date} » (AAAA-MM-JJ attendu)` }],
      exitCode: 2,
      written: [],
      editions: [],
    };
  }
  const dayDir = join(opts.outDir, opts.date);
  mkdirSync(dayDir, { recursive: true });
  const issues: Issue[] = [];
  const inputError = (file: string, e: unknown) =>
    issues.push({ rule: 'SCHEMA', level: 'error', message: `${file} illisible : ${message(e)}` });

  let openThreads: OpenThread[] = [];
  const contextPath = join(dayDir, 'context.json');
  if (existsSync(contextPath)) {
    try {
      openThreads = ContextSchema.parse(JSON.parse(readFileSync(contextPath, 'utf8'))).openThreads;
    } catch (e) {
      inputError('context.json', e);
    }
  }

  let texts: SourceTexts = buildSourceTexts([], []);
  let rawOk = true;
  const rawPath = join(dayDir, 'raw.json');
  if (existsSync(rawPath)) {
    try {
      RawCollectionSchema.parse(JSON.parse(readFileSync(rawPath, 'utf8')));
    } catch (e) {
      rawOk = false;
      inputError('raw.json', e);
    }
  }
  const whitelist = loadWhitelist(opts.whitelistPath);
  // Articles abonnés : lus seulement quand l'interrupteur est à on ; à off, `articles/` est ignoré.
  const articles = articlesSwitch(opts.articlesConfigPath, opts.sourcesPath);
  if (articles.error) issues.push({ rule: 'R1', level: 'warning', message: `articles.json illisible, articles abonnés ignorés : ${articles.error}` });
  if (articles.enabled) {
    try {
      for (const f of loadSubscriberArticles(dayDir, whitelist).rejected) issues.push({ rule: 'R1', level: 'warning', message: `articles/${f} ignoré : en-tête illisible, URL non https ou d’un autre média que sa clé` });
    } catch (e) {
      inputError('articles/', e);
    }
  }
  if (rawOk) {
    try {
      texts = loadSourceTexts(dayDir, defaultScope(whitelist), { subscriberArticles: articles.enabled });
    } catch (e) {
      inputError('newsletters/ ou articles/', e);
    }
  }

  const ctx = {
    texts,
    whitelist,
    prepaSubjects: parseProgrammeSubjects(readFileSync(opts.programmePath, 'utf8')),
    openThreads,
  };

  const written: string[] = [];
  const editions: RunVerifyResult['editions'] = [];
  for (const lang of LANGS) {
    const out = join(dayDir, `${lang}.verified.json`);
    rmSync(out, { force: true });
    const path = join(dayDir, `${lang}.json`);
    const fail = (msg: string) => {
      issues.push({ rule: 'SCHEMA', level: 'error', lang, message: msg });
      editions.push({ lang, written: false });
    };
    if (!existsSync(path)) {
      fail(`${lang}.json manquant`);
      continue;
    }
    let input: unknown;
    try {
      input = JSON.parse(readFileSync(path, 'utf8'));
    } catch (e) {
      fail(`JSON illisible : ${message(e)}`);
      continue;
    }
    const parsed = parseEdition(input);
    if (parsed.success && (parsed.data.lang !== lang || parsed.data.date !== opts.date)) {
      fail(`${lang}.json contient l’édition ${parsed.data.lang} du ${parsed.data.date} (attendu : ${lang} du ${opts.date})`);
      continue;
    }
    const r = verifyEdition(input, ctx);
    issues.push(...r.issues.map((i) => ({ ...i, lang })));
    if (r.edition) {
      writeFileSync(out, JSON.stringify(r.edition, null, 2) + '\n');
      written.push(out);
    }
    editions.push({ lang, written: r.edition !== null, ...(r.diversity ? { diversity: r.diversity } : {}) });
  }
  const exitCode = exitCodeFor(issues);
  const report = join(dayDir, 'verify-report.json');
  writeFileSync(
    report,
    JSON.stringify({ date: opts.date, generatedAt: new Date().toISOString(), exitCode, editions, issues }, null, 2) + '\n',
  );
  written.push(report);
  return { issues, exitCode, written, editions };
}
