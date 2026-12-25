import { parseArgs } from 'node:util';
import { LANGS, RUBRIC_KEYS } from '@daily-brief/schema';
import { parisToday } from '../lib/date';
import { articlesSwitch } from './config';
import { runArticles } from './run-articles';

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
  const { exitCode, report } = runArticles({ outDir: values.out!, date, configPath: values.config, sourcesPath: values.sources, dryRun });
  console.log(`brief:articles ${date}${dryRun ? ' (essai à blanc : rien n’est écrit)' : ''}${report.mode === 'abonnes' ? ' · mode abonnés' : ''}`);
  for (const i of report.issues) console.log(`[${i.level}] ${i.message}`);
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
  console.error(`brief:articles : ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}
