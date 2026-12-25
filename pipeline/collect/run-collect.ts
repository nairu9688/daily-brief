import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { IsoDateSchema, LANGS, RawCollectionSchema, type Lang, type RawArticle } from '@daily-brief/schema';
import { parisToday } from '../lib/date';
import { writeAtomic } from '../lib/fs';
import { hostOf } from '../lib/url';
import { canReadFull, loadWhitelist } from '../lib/whitelist';
import { RequestBudget } from './budget';
import { loadCollectConfig, THENEWSAPI_DAILY_CAP, type BudgetBucket, type CollectConfig } from './config';
import { dedupe } from './dedupe';
import { dropWrongLanguage } from './language';
import { applyEditionPerimeter } from './perimeter';
import { collectExa } from './exa';
import { collectGdelt } from './gdelt';
import { collectGoogleNewsItems, resolveGoogleNews, type GoogleNewsItem, type GoogleNewsStats } from './googlenews';
import { fillFullTexts, type FullTextStats } from './fulltext';
import { messageOf, type HttpFetch } from './http';
import { redactText, stripSecrets } from '../lib/redact';
import { sourcesMode, type SourceMode } from '../lib/sources-mode';
import { collectRss, loadFeeds } from './rss';
import { loadRubriques } from './rubriques';
import { collectTheNewsApi } from './thenewsapi';
import type { SourceContext, SourceName, SourceRun } from './types';
import { readDailyUsage, recordDailyUsage, utcDay } from './usage-ledger';
import { collectWebz } from './webz';

export type CollectKeys = { thenewsapi?: string; exa?: string; webz?: string };

export type RunCollectOptions = {
  outDir: string;
  date: string;
  keys: CollectKeys;
  fetch: HttpFetch;
  configPath: string;
  rubriquesPath: string;
  feedsPath: string;
  whitelistPath: string;
  /** Heure de la collecte (maintenant par défaut) : la fenêtre est `[now - windowHours, now]`. */
  now?: Date;
  /** Échéance globale de la collecte, en ms (20 min par défaut) : au-delà, tout appel restant est interrompu. */
  deadlineMs?: number;
  /** Attente entre deux requêtes GDELT (`setTimeout` par défaut) ; remplaçable dans les tests. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Mode des sources (pipeline/config/sources.json). Sans chemin : mode classique. En mode abonnés, Exa, Webz,
   * Google News, GDELT et TheNewsAPI ne sont jamais appelés ; seuls les flux RSS de `abonnes.rssBackup` sont lus.
   */
  sourcesPath?: string;
};

export type CollectIssue = { level: 'error' | 'warning'; source?: SourceName; message: string };

export type SourceReport = { used: boolean; requests: number; candidates: number; stoppedBy: string | null; errors: string[] };

export type CollectReport = {
  date: string;
  generatedAt: string;
  exitCode: 0 | 2;
  /**
   * Vrai si la collecte est moins complète que prévu : une source a été coupée (`stoppedBy` : clé refusée, quota,
   * 429, délai, échecs répétés), une exception inattendue, l'échéance globale dépassée, le registre d'usage
   * illisible ou impossible à écrire, la clé de la découverte principale absente ou cette source sans aucun candidat.
   * Exception : une source d'appoint sans clé (GDELT, ou Google News quand elle n'est pas la découverte principale)
   * coupée n'est qu'un avertissement : sa limite de débit vaut pour l'adresse de sortie, partagée, et ne dit rien de la collecte.
   * La routine continue, mais le signale dans sa notification finale. */
  degraded: boolean;
  /** Mode des sources : en mode abonnés, la découverte principale est le petit lot de flux RSS de secours. */
  mode: SourceMode;
  primary: CollectConfig['primary'] | 'rss' | null;
  articles: number;
  groups: number;
  perLang: Record<Lang, { articles: number; fullTexts: number; light: boolean }>;
  sources: Record<SourceName, SourceReport>;
  budget: {
    thenewsapi: { dailyCap: number; usedBefore: number; usedThisRun: number; perBucket: Record<BudgetBucket, number> | null };
    exa: { requests: number; max: number | null };
    webz: { requests: number; max: number | null };
    googlenews: { requests: number; max: number | null };
    gdelt: { requests: number; max: number | null };
  };
  /** Titres Google News : lus, déjà collectés, recherchés chez l'éditeur (Exa) et retrouvés ; null si la source n'a pas tourné. */
  googlenews: GoogleNewsStats | null;
  fulltext: Omit<FullTextStats, 'errors'> | null;
  /** Textes renvoyés par une API pour un domaine qui n'est pas `full`, écartés (R1). */
  discardedTexts: number;
  issues: CollectIssue[];
};

export type RunCollectResult = {
  exitCode: 0 | 2;
  report: CollectReport;
  /** Faux si collect-report.json n'a pas pu être écrit. */
  reportWritten: boolean;
  /** Faux si la collecte n'a pas démarré (date incorrecte, dossier de sortie impossible à créer) : il n'y a alors ni rapport ni résultat par langue. */
  started: boolean;
};

const SOURCES: SourceName[] = ['thenewsapi', 'exa', 'rss', 'googlenews', 'gdelt', 'webz'];
const KEY_NAMES: Record<keyof CollectKeys, string> = { thenewsapi: 'THENEWSAPI_KEY', exa: 'EXA_API_KEY', webz: 'WEBZ_TOKEN' };
const hasKey = (name: SourceName): name is keyof CollectKeys => Object.hasOwn(KEY_NAMES, name);
const SOURCE_LABELS: Record<keyof CollectKeys, string> = { thenewsapi: 'TheNewsAPI', exa: 'Exa', webz: 'Webz' };

function emptyReport(date: string, now: Date): CollectReport {
  return {
    date,
    generatedAt: now.toISOString(),
    exitCode: 2,
    degraded: false,
    mode: 'classique',
    primary: null,
    articles: 0,
    groups: 0,
    perLang: Object.fromEntries(LANGS.map((l) => [l, { articles: 0, fullTexts: 0, light: true }])) as CollectReport['perLang'],
    sources: Object.fromEntries(SOURCES.map((s) => [s, { used: false, requests: 0, candidates: 0, stoppedBy: null, errors: [] }])) as unknown as CollectReport['sources'],
    budget: {
      thenewsapi: { dailyCap: THENEWSAPI_DAILY_CAP, usedBefore: 0, usedThisRun: 0, perBucket: null },
      exa: { requests: 0, max: null },
      webz: { requests: 0, max: null },
      googlenews: { requests: 0, max: null },
      gdelt: { requests: 0, max: null },
    },
    googlenews: null,
    fulltext: null,
    discardedTexts: 0,
    issues: [],
  };
}

/**
 * `brief:collect` : interroge chaque source indépendamment (une source en échec n'arrête pas les
 * autres), dédoublonne, complète les textes des domaines `full`, puis écrit `out/<date>/raw.json`
 * et `collect-report.json`. Les anciens fichiers sont supprimés d'abord ; le rapport est toujours
 * écrit, sans aucun secret. Code 0 si au moins un article, 2 sinon.
 */
export async function runCollect(opts: RunCollectOptions): Promise<RunCollectResult> {
  const now = opts.now ?? new Date();
  const report = emptyReport(opts.date, now);
  const secrets = [opts.keys.thenewsapi, opts.keys.exa, opts.keys.webz];
  const clean = (m: string) => redactText(m, secrets);
  const issue = (level: CollectIssue['level'], message: string, source?: SourceName) =>
    report.issues.push({ level, ...(source ? { source } : {}), message: clean(message) });

  if (!IsoDateSchema.safeParse(opts.date).success) {
    issue('error', `date incorrecte : « ${opts.date} »`);
    return { exitCode: 2, report, reportWritten: false, started: false };
  }
  const today = parisToday(now);
  if (opts.date !== today) issue('warning', `date demandée ${opts.date} ≠ aujourd’hui ${today} à Paris : fenêtre de collecte = 24 h avant maintenant, pas la date demandée`);
  const dayDir = join(opts.outDir, opts.date);
  const rawPath = join(dayDir, 'raw.json');
  const reportPath = join(dayDir, 'collect-report.json');
  try {
    mkdirSync(dayDir, { recursive: true });
  } catch (e) {
    issue('error', `dossier de sortie impossible à créer : ${messageOf(e)}`);
    return { exitCode: 2, report, reportWritten: false, started: false };
  }

  let lightThreshold = 15;
  let minChars = 0;
  const finish = (articles: RawArticle[] | null): RunCollectResult => {
    const list = articles ?? [];
    report.articles = list.length;
    report.groups = new Set(list.map((a) => a.groupId)).size;
    for (const lang of LANGS) {
      const mine = list.filter((a) => a.lang === lang);
      const fullTexts = mine.filter((a) => a.text !== null).length;
      const long = mine.filter((a) => a.text !== null && a.text.length >= minChars).length;
      report.perLang[lang] = { articles: mine.length, fullTexts, light: long < lightThreshold };
    }
    report.exitCode = list.length > 0 ? 0 : 2;
    let reportWritten = true;
    try {
      // Les messages sont déjà masqués à l'ajout : ne retirer ici que les secrets connus garde le JSON valide.
      writeAtomic(reportPath, stripSecrets(JSON.stringify(report, null, 2), secrets) + '\n');
    } catch {
      reportWritten = false;
    }
    // Sans rapport, l'édition ne sait pas si elle est allégée (`light`) : la collecte échoue.
    if (!reportWritten && report.exitCode === 0) report.exitCode = 2;
    // Code 2 = pas de raw.json.
    if (report.exitCode === 2) {
      try {
        rmSync(rawPath, { force: true });
      } catch {
        /* raw.json n'est pas un fichier : rien à retirer */
      }
    }
    return { exitCode: report.exitCode, report, reportWritten, started: true };
  };

  // Échéance globale : tout appel lancé après l'échéance échoue aussitôt (délai dépassé : la source est coupée),
  // et tout appel en cours est interrompu par le signal. Les sources n'ont pas besoin de le connaître.
  const global = AbortSignal.timeout(opts.deadlineMs ?? 20 * 60_000);
  const guardedFetch: HttpFetch = async (url, init) => {
    if (global.aborted) throw Object.assign(new Error('délai global dépassé'), { name: 'TimeoutError' });
    return opts.fetch(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, global]) : global });
  };

  try {
    try {
      rmSync(rawPath, { force: true });
      rmSync(reportPath, { force: true });
    } catch (e) {
      issue('error', `anciens fichiers impossibles à supprimer : ${messageOf(e)}`);
      return finish(null);
    }
    let config: CollectConfig;
    let ctx: SourceContext;
    let feeds: ReturnType<typeof loadFeeds>;
    try {
      config = loadCollectConfig(opts.configPath);
      const whitelist = loadWhitelist(opts.whitelistPath);
      ctx = {
        fetch: guardedFetch,
        whitelist,
        config,
        rubriques: loadRubriques(opts.rubriquesPath),
        now,
        windowStart: new Date(now.getTime() - config.windowHours * 3_600_000),
        ...(opts.sleep ? { sleep: opts.sleep } : {}),
      };
      feeds = loadFeeds(opts.feedsPath);
    } catch (e) {
      issue('error', `configuration illisible : ${messageOf(e)}`);
      return finish(null);
    }
    // Mode abonnés : les fiches de l'agent abonné sont la source principale ; ici, rien de payant ni d'instable.
    let primary: CollectConfig['primary'] | 'rss' = config.primary;
    let paidApis = true;
    if (opts.sourcesPath) {
      const s = sourcesMode(opts.sourcesPath);
      if (s.error) issue('warning', `sources.json illisible, mode classique : ${s.error}`);
      report.mode = s.mode;
      if (s.mode === 'abonnes') {
        const backup = s.config!.abonnes.rssBackup;
        for (const u of backup) if (!feeds.some((f) => f.url === u)) issue('warning', `mode abonnés : flux de secours absent de feeds.json, ignoré : ${u}`);
        feeds = feeds.filter((f) => backup.includes(f.url));
        config = { ...config, thenewsapi: { ...config.thenewsapi, enabled: false }, googlenews: { ...config.googlenews, enabled: false }, gdelt: { ...config.gdelt, enabled: false } };
        ctx = { ...ctx, config };
        primary = 'rss';
        paidApis = false;
      }
    }
    report.primary = primary;
    lightThreshold = config.lightThreshold;
    minChars = config.fulltext.minChars;
    if (paidApis) report.budget.exa.max = config.exa.maxRequests;
    if (paidApis) report.budget.webz.max = config.webz.maxRequests;
    if (config.googlenews.enabled) report.budget.googlenews.max = config.googlenews.maxRequests;
    if (config.gdelt.enabled) report.budget.gdelt.max = config.gdelt.maxRequests;
    /** Source d'appoint sans clé : sa coupure n'est qu'un avertissement (voir `degraded`). */
    const auxiliary = (name: SourceName) => (name === 'gdelt' || name === 'googlenews') && name !== primary;

    const runs: Partial<Record<SourceName, SourceRun>> = {};
    const record = (name: SourceName, run: SourceRun) => {
      runs[name] = run;
      if (run.stoppedBy !== null && !auxiliary(name)) report.degraded = true;
      report.sources[name] = { used: true, requests: run.requests, candidates: run.candidates.length, stoppedBy: run.stoppedBy, errors: run.errors.map(clean) };
      report.discardedTexts += run.discardedTexts;
      const authCut = run.stoppedBy !== null && /^HTTP (401|402|403)$/.test(run.stoppedBy) && hasKey(name);
      if (authCut) report.degraded = true;
      // Clé refusée ou quota épuisé : d'abord un message qui nomme la clé à corriger (repris par la notification finale).
      if (authCut && hasKey(name)) {
        const status = run.stoppedBy!.slice(5);
        const key = KEY_NAMES[name];
        issue('error', status === '402' ? `${key} : quota épuisé chez ${SOURCE_LABELS[name]} (HTTP 402)` : `${key} refusée par ${SOURCE_LABELS[name]} (HTTP ${status}) : clé invalide, expirée ou mal copiée, à corriger dans Vault`, name);
      }
      // La coupure par clé refusée ou quota épuisé est une erreur, pas un simple avertissement.
      for (const m of run.errors) issue(authCut && m.endsWith('source coupée') ? 'error' : 'warning', m, name);
      if (run.undated > 0) issue('warning', `${run.undated} article(s) sans date écarté(s)`, name);
    };
    /** Exception inattendue d'une source : consignée sans arrêter les autres. */
    const failed = (name: SourceName, e: unknown) => {
      report.sources[name].used = true;
      if (!auxiliary(name)) report.degraded = true;
      issue(auxiliary(name) ? 'warning' : 'error', `${name} : erreur inattendue : ${messageOf(e)}`, name);
    };
    /** Lance une source ; une exception inattendue est consignée sans arrêter les autres. */
    const guarded = async (name: SourceName, fn: () => Promise<SourceRun>) => {
      try {
        record(name, await fn());
      } catch (e) {
        failed(name, e);
      }
    };
    /** Lance une source sans consigner son bilan : les sources lancées ensemble sont consignées ensuite, dans un ordre fixe. */
    const settle = async (fn: () => Promise<SourceRun>): Promise<{ run: SourceRun } | { error: unknown }> => {
      try {
        return { run: await fn() };
      } catch (e) {
        return { error: e };
      }
    };
    const missing = (k: keyof CollectKeys, what: string) => issue('warning', `${KEY_NAMES[k]} absente : ${what}`, k);

    // 1. TheNewsAPI, seulement si elle est activée (arrêtée le 20/12/2026 : quota épuisé chaque matin).
    if (config.thenewsapi.enabled) {
      const token = opts.keys.thenewsapi;
      if (token) {
        const ledgerPath = join(opts.outDir, 'thenewsapi-usage.json');
        const day = utcDay(now);
        const before = readDailyUsage(ledgerPath, day, THENEWSAPI_DAILY_CAP);
        if (before.error) {
          issue('error', before.error, 'thenewsapi');
          report.degraded = true;
        }
        if (before.warning) issue('warning', before.warning, 'thenewsapi');
        const { total, ...limits } = config.thenewsapi.budget;
        // Chaque requête réservée est inscrite aussitôt au registre : un passage interrompu ne perd pas son compte.
        let ledgerFailure: string | null = null;
        const onTake = before.error
          ? undefined
          : (spent: number) => {
              try {
                recordDailyUsage(ledgerPath, day, before.used + spent);
              } catch (e) {
                ledgerFailure ??= messageOf(e);
                throw e;
              }
            };
        const budget = new RequestBudget<BudgetBucket>(limits, Math.max(0, Math.min(total, THENEWSAPI_DAILY_CAP - before.used)), onTake);
        report.budget.thenewsapi.usedBefore = before.used;
        try {
          await guarded('thenewsapi', () => collectTheNewsApi(ctx, token, budget));
        } finally {
          report.budget.thenewsapi.usedThisRun = budget.spentTotal;
          report.budget.thenewsapi.perBucket = budget.usage();
          // Filet de sécurité : `recordDailyUsage` ne fait jamais reculer le compte.
          if (!before.error) {
            try {
              recordDailyUsage(ledgerPath, day, before.used + budget.spentTotal);
            } catch (e) {
              ledgerFailure ??= messageOf(e);
            }
          }
          if (ledgerFailure !== null) report.degraded = true;
          if (ledgerFailure !== null) issue('error', `registre d’usage non écrit : ${ledgerFailure}`, 'thenewsapi');
        }
      } else missing('thenewsapi', 'TheNewsAPI ignorée');
    }

    // 2. En même temps : Exa (domaines full avec texte ; recherche ouverte en plus si Exa est la découverte principale),
    //    flux RSS des domaines full et feed, GDELT et les flux Google News (sans clé). Bilans consignés ensuite, dans cet ordre.
    if (paidApis && !opts.keys.exa) missing('exa', config.primary === 'exa' ? 'découverte principale (Exa) indisponible' : 'Exa ignorée');
    let gnItems: GoogleNewsItem[] = [];
    const exaKey = paidApis ? opts.keys.exa : undefined;
    const parallel: [SourceName, Promise<{ run: SourceRun } | { error: unknown }>][] = [
      ...(exaKey ? [['exa', settle(() => collectExa(ctx, exaKey, { broad: config.primary === 'exa' }))] as [SourceName, ReturnType<typeof settle>]] : []),
      ['rss', settle(() => collectRss(ctx, feeds))],
      ...(config.gdelt.enabled ? [['gdelt', settle(() => collectGdelt(ctx))] as [SourceName, ReturnType<typeof settle>]] : []),
      ...(config.googlenews.enabled
        ? [
            [
              'googlenews',
              settle(async () => {
                const r = await collectGoogleNewsItems(ctx);
                gnItems = r.items;
                return r.run;
              }),
            ] as [SourceName, ReturnType<typeof settle>],
          ]
        : []),
    ];
    const settled = await Promise.all(parallel.map(async ([name, p]) => [name, await p] as const));
    let gnRun: SourceRun | null = null;
    for (const [name, r] of settled) {
      if ('error' in r) failed(name, r.error);
      else if (name === 'googlenews') gnRun = r.run;
      else record(name, r.run);
    }
    report.budget.exa.requests = runs.exa?.requests ?? 0;
    report.budget.gdelt.requests = runs.gdelt?.requests ?? 0;

    // 3. Google News : titres déjà collectés comptés, les autres recherchés chez leur éditeur (Exa), puis bilan.
    if (gnRun) {
      const run = gnRun;
      const pool = SOURCES.flatMap((s) => runs[s]?.candidates ?? []);
      await guarded('googlenews', async () => {
        report.googlenews = await resolveGoogleNews(ctx, gnItems, pool, exaKey, run);
        return run;
      });
      report.budget.googlenews.requests = run.requests;
      const g = report.googlenews;
      if (g && g.notLookedUp > 0 && !exaKey) issue('warning', `${g.notLookedUp} titre(s) de médias de la liste blanche non recherchés chez l’éditeur : EXA_API_KEY absente`, 'googlenews');
      if (g?.lookupsStoppedBy) issue('warning', `recherches chez l’éditeur arrêtées (${g.lookupsStoppedBy}) : ${g.notLookedUp} titre(s) non recherché(s)`, 'googlenews');
    }

    // 4. Webz en secours, pour les langues où la découverte principale est sous le seuil.
    const primaryRun = runs[primary];
    // Sans clé, sans réponse ou sans aucun candidat, la découverte principale manque : édition moins riche.
    if (primaryRun === undefined || primaryRun.candidates.length === 0) report.degraded = true;
    const below = LANGS.filter((l) => (primaryRun?.candidates.filter((c) => c.article.lang === l).length ?? 0) < config.webz.fallbackBelow);
    if (below.length > 0 && paidApis) {
      if (opts.keys.webz) {
        const token = opts.keys.webz;
        await guarded('webz', () => collectWebz(ctx, token, below));
        report.budget.webz.requests = runs.webz?.requests ?? 0;
      } else missing('webz', `secours indisponible pour ${below.join(', ')}`);
    }

    // 5. Dédoublonnage, textes intégraux (domaines full seulement), dernière garde R1.
    const { kept: candidates, dropped } = applyEditionPerimeter(
      SOURCES.flatMap((s) => runs[s]?.candidates ?? []),
      ctx.whitelist,
    );
    if (dropped > 0) issue('warning', `R2 : ${dropped} article(s) en espagnol d'un média non espagnol (ou de pays inconnu) écarté(s)`);
    let articles = dedupe(candidates, ctx.whitelist);
    const ft = config.fulltext;
    const filled = await fillFullTexts(articles, { whitelist: ctx.whitelist, fetch: guardedFetch, ...ft });
    articles = filled.articles;
    const { errors: ftErrors, ...ftStats } = filled.stats;
    report.fulltext = ftStats;
    if (ftErrors.length > 0) issue('warning', `textes intégraux non lus : ${ftErrors.join(' ; ')}`);
    articles = articles.map((a) => {
      if (a.text === null || canReadFull(ctx.whitelist, a.url)) return a;
      report.discardedTexts++;
      return { ...a, text: null };
    });

    // Langue : un article dont le texte est nettement dans une autre langue que celle annoncée est écarté.
    const language = dropWrongLanguage(articles);
    articles = language.kept;
    if (language.dropped.length > 0) {
      const hosts = [...new Set(language.dropped.map((a) => hostOf(a.url)))].join(', ');
      issue('warning', `langue : ${language.dropped.length} article(s) dans une autre langue que celle annoncée écarté(s) (${hosts})`);
    }

    if (global.aborted) {
      report.degraded = true;
      issue('error', 'délai global dépassé : appels restants interrompus');
    }
    if (articles.length === 0) {
      issue('error', 'aucun article collecté : raw.json non écrit');
      return finish(null);
    }
    const collection = RawCollectionSchema.parse({
      date: opts.date,
      collectedAt: now.toISOString(),
      articles,
      errors: report.issues.filter((i) => i.source).map((i) => ({ source: i.source!, message: i.message })),
    });
    writeAtomic(rawPath, stripSecrets(JSON.stringify(collection, null, 2), secrets) + '\n');
    return finish(collection.articles);
  } catch (e) {
    // Quoi qu'il arrive, le rapport est écrit et aucun raw.json partiel ne reste.
    issue('error', `erreur inattendue : ${messageOf(e)}`);
    return finish(null);
  }
}
