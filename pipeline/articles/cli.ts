import { parseArgs } from 'node:util';
import { LANGS, RUBRIC_KEYS } from '@daily-brief/schema';
import { parisToday } from '../lib/date';
import { loadEnv } from '../lib/env';
import { redactText } from '../lib/redact';
import { SOURCES_PATH } from '../lib/sources-mode';
import { createSupabaseClient, type SupabaseFetch } from '../supabase/client';
import { supabaseConfig } from '../supabase/config';
import { articlesSwitch } from './config';
import { runArticles, type ArticlesOrigin } from './run-articles';
import { runArticlesFromSupabase } from './supabase-source';

const SECRET_ENV = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];

try {
  const { values } = parseArgs({
    options: {
      date: { type: 'string' },
      out: { type: 'string', default: 'out' },
      config: { type: 'string' },
      sources: { type: 'string' },
      status: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      verbose: { type: 'boolean', default: false },
      // Origine des fiches : Supabase par défaut en mode abonnés, Gmail (dossier articles/gmail/) en mode classique.
      'from-supabase': { type: 'boolean', default: false },
      'from-gmail-dir': { type: 'boolean', default: false },
    },
  });
  if (values.status) {
    // Lu par la routine (ROUTINE.md, étape 5 bis) : « activés » ou « désactivés », toujours en code 0.
    const s = articlesSwitch(values.config, values.sources);
    console.log(`articles abonnés : ${s.enabled ? 'activés' : 'désactivés'}${s.enabled && s.mode === 'abonnes' ? ' (mode abonnés)' : ''}`);
    if (s.error) console.error(`configuration illisible : ${s.error}`);
    process.exit(0);
  }
  const date = values.date ?? parisToday();
  const dryRun = values['dry-run']!;
  if (values['from-supabase'] && values['from-gmail-dir']) throw new Error('--from-supabase et --from-gmail-dir : choisir l’un ou l’autre');
  const sw = articlesSwitch(values.config, values.sources ?? SOURCES_PATH);
  const origin: ArticlesOrigin = values['from-supabase'] ? 'supabase' : values['from-gmail-dir'] ? 'gmail' : sw.mode === 'abonnes' ? 'supabase' : 'gmail';
  const opts = { outDir: values.out!, date, configPath: values.config, sourcesPath: values.sources, dryRun };
  let result: ReturnType<typeof runArticles>;
  if (origin === 'supabase') {
    loadEnv(SECRET_ENV);
    const cfg = supabaseConfig(process.env);
    const client = cfg.ok ? createSupabaseClient(cfg.config, fetch as SupabaseFetch) : null;
    result = await runArticlesFromSupabase({ ...opts, client, clientError: cfg.ok ? undefined : cfg.error });
  } else {
    result = runArticles({ ...opts, origin });
  }
  const { exitCode, report } = result;
  const secrets = [process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()];
  console.log(`brief:articles ${date}${dryRun ? ' (essai à blanc : rien n’est écrit)' : ''}${report.mode === 'abonnes' ? ' · mode abonnés' : ''}`);
  console.log(
    report.origin === 'supabase'
      ? `origine : dépôts Supabase (garde : jeton de dépôt)${report.deposits ? `, ${report.deposits.accepted} fiche(s) relevée(s), ${report.deposits.rejected} dépôt(s) refusé(s)` : ''}`
      : 'origine : Gmail, out/D/articles/gmail/ (garde : in:sent et expéditeur)',
  );
  for (const i of report.issues) console.log(`[${i.level}] ${redactText(i.message, secrets)}`);
  // Liste fiche par fiche en essai à blanc ou sur demande ; sinon un bilan par édition (la liste est dans index.md).
  if (dryRun || values.verbose) {
    for (const w of report.written) console.log(`${w.file} · ${w.edition.toUpperCase()} · ${w.rubric} · ${w.outlet}${w.via === 'direct' ? '' : ` (via ${w.via})`}${w.listed ? '' : ' (hors liste)'} · ${w.complete ? 'complet' : 'titre + lien'} · ${w.url}`);
  }
  for (const l of LANGS) {
    const mine = report.written.filter((w) => w.edition === l);
    if (!mine.length) continue;
    const per = RUBRIC_KEYS.map((k) => [k, mine.filter((w) => w.rubric === k).length] as const).filter(([, n]) => n > 0);
    console.log(`${l.toUpperCase()} : ${mine.length} (${per.map(([k, n]) => `${k} ${n}`).join(', ')})`);
  }
  console.log(`${report.written.length} fiche(s) ${dryRun ? 'à écrire' : 'écrite(s)'}, ${report.skipped.length} ignorée(s)${report.bilan.length ? `, bilan consigné` : ''}${report.index ? ', index.md écrit' : ''}${report.enabled ? '' : ' ; interrupteur à off'}`);
  process.exit(exitCode);
} catch (e) {
  console.error(`brief:articles : ${redactText(e instanceof Error ? e.message : String(e), [process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()])}`);
  process.exit(2);
}
