import { parseArgs } from 'node:util';
import { MODE_LABEL, sourcesMode } from '../lib/sources-mode';

/**
 * `npm run brief:sources -- --status` : mode des sources (pipeline/config/sources.json), lu par la routine
 * (ROUTINE.md, étape 1). Première ligne : « mode des sources : classique » ou « mode des sources : abonnés ».
 * Toujours en code 0 ; un fichier illisible compte comme « classique » (raison sur la sortie d'erreur).
 */
try {
  const { values } = parseArgs({ options: { status: { type: 'boolean', default: true }, config: { type: 'string' } } });
  const s = sourcesMode(values.config);
  console.log(`mode des sources : ${MODE_LABEL[s.mode]}`);
  if (s.mode === 'abonnes') {
    console.log('fiches abonnés : toujours lues (étape articles), source principale');
    console.log('Exa, Webz, Google News, GDELT et TheNewsAPI : coupés (aucun appel)');
    console.log('newsletters Gmail : sautées (brief:newsletters ne tourne pas)');
    console.log(`flux RSS de secours : ${s.config!.abonnes.rssBackup.length}`);
  } else {
    console.log('collecte complète (Google News, GDELT, Exa, Webz, flux RSS), newsletters Gmail ; fiches abonnés selon articles.json');
  }
  if (s.error) console.error(`sources.json illisible, mode classique : ${s.error}`);
  process.exit(0);
} catch (e) {
  console.log('mode des sources : classique');
  console.error(`brief:sources : ${e instanceof Error ? e.message : String(e)}`);
  process.exit(0);
}
