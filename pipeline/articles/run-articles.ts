import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { IsoDateSchema } from '@daily-brief/schema';
import { writeAtomic } from '../lib/fs';
import { hostOf, tryNormalizeUrl } from '../lib/url';
import { loadWhitelist, lookupDomain, outletOf, type OutletIdentity, type Whitelist } from '../lib/whitelist';
import { WHITELIST_PATH } from '../newsletters/run-newsletters';
import { formatArticleFile, type ArticleFile } from './article-file';
import { loadArticlesConfig, type ArticlesConfig } from './config';
import { isEuropresse, parseArticleText, parseSubject, resolveOutlet, senderAddress, unwrapMailLines, type ArticleHeader } from './parse';

/** Message tel que la routine l'enregistre depuis le connecteur Gmail (`text` : `plaintextBody`), sans rien réécrire. */
export const GmailArticleSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  subject: z.string(),
  date: z.string().min(1),
  text: z.string().min(1),
  /** Libellés Gmail, s'ils sont enregistrés : le message doit alors porter SENT. */
  labelIds: z.array(z.string()).nullish(),
});

export const MAX_MESSAGE_BYTES = 1024 * 1024;

export type ArticlesIssue = { level: 'error' | 'warning'; message: string };
export type ArticlesReport = {
  date: string;
  generatedAt: string;
  enabled: boolean;
  dryRun: boolean;
  exitCode: 0 | 2;
  written: { file: string; messageId: string; outlet: string; europresse: boolean; complete: boolean; url: string }[];
  skipped: { file: string; reason: string }[];
  /** Messages « bilan » de l'agent : consignés, jamais lus comme source. */
  bilan: string[];
  issues: ArticlesIssue[];
};

export type RunArticlesOptions = { outDir: string; date: string; configPath?: string; whitelistPath?: string; dryRun?: boolean; now?: Date };

const fold = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * URL de citation d'un article lu sur Europresse sans URL d'origine : la page d'accueil du journal,
 * avec un identifiant stable (média, titre, date de l'article). Elle est sur le domaine du média
 * (pays R2, nom R3 inchangés) et ne compte comme lue que par ce canal.
 */
export function europresseUrl(outlet: OutletIdentity, title: string, date: string): string {
  const id = createHash('sha256').update(`${outlet.key}\n${fold(title)}\n${date}`).digest('hex').slice(0, 12);
  return `https://${outlet.key}/?europresse=${id}`;
}

type Kept = { file: string; messageId: string; header: ArticleHeader; body: string; outlet: OutletIdentity; url: string; europresse: boolean };

/**
 * `brief:articles` : convertit mécaniquement les articles que Naïm s'est envoyés (`out/<date>/articles/gmail/*.json`,
 * enregistrés par la routine) en `out/<date>/articles/<nn>-<média>.md`, que brief:verify compte comme lus (R1)
 * quand l'interrupteur de articles.json est à `true`. Interrupteur à `false` : rien n'est écrit (rapport seulement) ;
 * `dryRun` lit et contrôle tout sans rien écrire, interrupteur ou non. Code 0 (même sans message), 2 si la date
 * ou la configuration est inutilisable.
 */
export function runArticles(opts: RunArticlesOptions): { exitCode: 0 | 2; report: ArticlesReport } {
  const now = opts.now ?? new Date();
  const dryRun = opts.dryRun ?? false;
  const report: ArticlesReport = { date: opts.date, generatedAt: now.toISOString(), enabled: false, dryRun, exitCode: 2, written: [], skipped: [], bilan: [], issues: [] };
  const issue = (level: ArticlesIssue['level'], message: string) => report.issues.push({ level, message });
  if (!IsoDateSchema.safeParse(opts.date).success) {
    issue('error', `date incorrecte : « ${opts.date} »`);
    return { exitCode: 2, report };
  }
  const dir = join(opts.outDir, opts.date, 'articles');
  const finish = (exitCode: 0 | 2) => {
    report.exitCode = exitCode;
    if (dryRun) return { exitCode, report };
    try {
      mkdirSync(join(opts.outDir, opts.date), { recursive: true });
      writeAtomic(join(opts.outDir, opts.date, 'articles-report.json'), JSON.stringify(report, null, 2) + '\n');
    } catch (e) {
      issue('error', `articles-report.json impossible à écrire : ${(e as Error).message}`);
    }
    return { exitCode, report };
  };

  let config: ArticlesConfig;
  try {
    config = loadArticlesConfig(opts.configPath);
  } catch (e) {
    issue('error', `articles.json invalide : ${e instanceof z.ZodError ? e.issues.map((i) => i.message).slice(0, 3).join(' ; ') : (e as Error).message}`);
    return finish(2);
  }
  report.enabled = config.enabled;
  if (!config.enabled && !dryRun) {
    issue('warning', 'articles abonnés désactivés (articles.json, enabled: false) : rien n’est écrit');
    return finish(0);
  }
  let whitelist: Whitelist;
  try {
    whitelist = loadWhitelist(opts.whitelistPath ?? WHITELIST_PATH);
  } catch (e) {
    issue('error', `whitelist.json invalide : ${(e as Error).message}`);
    return finish(2);
  }
  if (!dryRun) {
    try {
      mkdirSync(dir, { recursive: true });
      for (const f of readdirSync(dir)) if (f.endsWith('.md')) rmSync(join(dir, f));
    } catch (e) {
      issue('error', `ancien article impossible à supprimer : ${(e as Error).message}`);
      return finish(2);
    }
  }

  const gmailDir = join(dir, 'gmail');
  const files = existsSync(gmailDir) ? readdirSync(gmailDir).filter((f) => f.endsWith('.json')).sort() : [];
  if (files.length === 0) {
    issue('warning', 'aucun article enregistré : brief rédigé sans article abonné');
    return finish(0);
  }

  const skip = (file: string, reason: string) => {
    report.skipped.push({ file, reason });
    issue('warning', `${file} : ${reason}`);
  };
  const candidates: Kept[] = [];
  for (const file of files) {
    try {
      if (statSync(join(gmailDir, file)).size > MAX_MESSAGE_BYTES) {
        skip(file, `message trop lourd (plus de ${MAX_MESSAGE_BYTES} octets)`);
        continue;
      }
      const parsed = GmailArticleSchema.safeParse(JSON.parse(readFileSync(join(gmailDir, file), 'utf8')));
      if (!parsed.success) {
        skip(file, `message illisible : ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join(' ; ')}`);
        continue;
      }
      const m = parsed.data;
      if (senderAddress(m.from) !== config.sender) {
        skip(file, `expéditeur refusé : ${m.from.slice(0, 80)}`);
        continue;
      }
      if (m.labelIds && !m.labelIds.includes('SENT')) {
        skip(file, 'message absent des envoyés (labelIds sans SENT)');
        continue;
      }
      const subject = parseSubject(m.subject);
      if (!subject) {
        skip(file, `sujet illisible : « ${m.subject.slice(0, 80)} »`);
        continue;
      }
      if (subject.date !== opts.date) {
        skip(file, `sujet daté du ${subject.date} (attendu : ${opts.date})`);
        continue;
      }
      if (subject.bilan) {
        report.bilan.push(m.id);
        continue;
      }
      const text = parseArticleText(m.text);
      if (!text.ok) {
        skip(file, `en-tête illisible : ${text.reason}`);
        continue;
      }
      const { header } = text;
      // Lignes repliées par le client mail recollées (citation et orateur sur une même ligne, R5).
      const body = unwrapMailLines(text.body);
      if (header.date > opts.date) {
        skip(file, `article daté du ${header.date} (après le brief du ${opts.date})`);
        continue;
      }
      if (body.length > config.maxTextChars) {
        skip(file, `texte trop long (${body.length} caractères, ${config.maxTextChars} au plus ; jamais tronqué)`);
        continue;
      }
      const europresse = isEuropresse(header.source);
      const named = resolveOutlet(header.source, whitelist, config.outletAliases);
      let url: string;
      let outlet: OutletIdentity | null = named;
      const europresseLink = header.url !== 'europresse' && /(^|\.)europresse\.com$/.test(hostOf(header.url));
      if (header.url === 'europresse' || europresseLink) {
        if (!europresse) {
          skip(file, 'URL « europresse » pour une source hors Europresse');
          continue;
        }
        if (!named) {
          skip(file, `média inconnu : « ${header.source.slice(0, 60)} » (à ajouter à whitelist.json ou aux alias de articles.json)`);
          continue;
        }
        if (europresseLink) issue('warning', `${file} : lien Europresse (lié à la session) remplacé par l’URL stable du journal`);
        url = europresseUrl(named, header.title, header.date);
      } else {
        if (!lookupDomain(whitelist, header.url)) {
          skip(file, `URL hors liste blanche : ${hostOf(header.url)}`);
          continue;
        }
        const byUrl = outletOf(whitelist, header.url);
        if (named && named.key !== byUrl.key) {
          skip(file, `URL d’un autre média (${byUrl.key} pour ${named.key})`);
          continue;
        }
        if (!named) issue('warning', `${file} : média « ${header.source.slice(0, 60)} » inconnu, identifié par son URL (${byUrl.name})`);
        outlet = byUrl;
        url = header.url;
      }
      candidates.push({ file, messageId: m.id, header, body, outlet: outlet!, url, europresse });
    } catch (e) {
      skip(file, `message illisible : ${(e as Error).message}`);
    }
  }

  // Doublons (même URL, ou même titre du même média), puis plafonds, dans l'ordre des fichiers.
  const byUrl = new Map<string, string>();
  const byTitle = new Map<string, string>();
  const chosen: Kept[] = [];
  let europresseCount = 0;
  for (const k of candidates) {
    const u = tryNormalizeUrl(k.url) ?? k.url;
    const t = `${k.outlet.key}\n${fold(k.header.title)}`;
    const dup = byUrl.get(u) ?? byTitle.get(t);
    if (dup) {
      skip(k.file, `doublon (même article que ${dup})`);
      continue;
    }
    byUrl.set(u, k.file);
    byTitle.set(t, k.file);
    if (k.europresse && europresseCount >= config.maxEuropresse) {
      skip(k.file, `plafond Europresse (${config.maxEuropresse} par jour)`);
      continue;
    }
    if (chosen.length >= config.maxPerDay) {
      skip(k.file, `plafond du jour (${config.maxPerDay} articles)`);
      continue;
    }
    if (k.europresse) europresseCount++;
    chosen.push(k);
  }

  chosen.forEach((k, i) => {
    const name = `${String(i + 1).padStart(2, '0')}-${k.outlet.key.replace(/\./g, '-')}.md`;
    const a: ArticleFile = {
      article: k.messageId,
      source: k.header.source,
      outlet: k.outlet.key,
      outletName: k.outlet.name,
      title: k.header.title,
      author: k.header.author,
      date: k.header.date,
      lang: k.header.lang,
      url: k.url,
      originalUrl: k.header.url,
      europresse: k.europresse,
      rubric: k.header.rubric,
      complete: k.header.complete,
    };
    try {
      if (!dryRun) writeAtomic(join(dir, name), formatArticleFile(a, k.body));
      report.written.push({ file: name, messageId: k.messageId, outlet: k.outlet.key, europresse: k.europresse, complete: k.header.complete, url: k.url });
    } catch (e) {
      issue('error', `${name} impossible à écrire : ${(e as Error).message}`);
    }
  });
  return finish(0);
}
