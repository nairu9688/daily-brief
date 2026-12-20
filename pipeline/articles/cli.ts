import { parseArgs } from 'node:util';
import { parisToday } from '../lib/date';
import { articlesSwitch } from './config';
import { runArticles } from './run-articles';

try {
  const { values } = parseArgs({
    options: {
      date: { type: 'string' },
      out: { type: 'string', default: 'out' },
      config: { type: 'string' },
      status: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  if (values.status) {
    // Lu par la routine (ROUTINE.md, étape 5 bis) : « activés » ou « désactivés », toujours en code 0.
    const s = articlesSwitch(values.config);
    console.log(`articles abonnés : ${s.enabled ? 'activés' : 'désactivés'}`);
    if (s.error) console.error(`articles.json illisible : ${s.error}`);
    process.exit(0);
  }
  const date = values.date ?? parisToday();
  const dryRun = values['dry-run']!;
  const { exitCode, report } = runArticles({ outDir: values.out!, date, configPath: values.config, dryRun });
  console.log(`brief:articles ${date}${dryRun ? ' (essai à blanc : rien n’est écrit)' : ''}`);
  for (const i of report.issues) console.log(`[${i.level}] ${i.message}`);
  for (const w of report.written) console.log(`${w.file} · ${w.outlet}${w.europresse ? ' (Europresse)' : ''} · ${w.complete ? 'complet' : 'titre + lien'} · ${w.url}`);
  console.log(`${report.written.length} article(s) ${dryRun ? 'à écrire' : 'écrit(s)'}, ${report.skipped.length} ignoré(s)${report.bilan.length ? `, bilan consigné` : ''}${report.enabled ? '' : ' ; interrupteur à off'}`);
  process.exit(exitCode);
} catch (e) {
  console.error(`brief:articles : ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}
