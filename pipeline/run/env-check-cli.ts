import { sourcesMode } from '../lib/sources-mode';
import { checkEnvFile } from './env-check';

// En mode abonnés (pipeline/config/sources.json), les clés Exa et Webz ne sont qu'une information.
const { exitCode, lines } = checkEnvFile(process.argv[2] ?? '.env', { mode: sourcesMode().mode });
for (const l of lines) console.log(l);
console.log(exitCode === 0 ? '.env prêt.' : '.env incomplet : le pipeline ne peut pas lire ni écrire Supabase.');
process.exit(exitCode);
