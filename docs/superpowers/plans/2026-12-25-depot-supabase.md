# Dépôt des fiches abonnés dans Supabase (25/12/2026)

Contexte : l'agent abonné (Le Monde, Europresse, e-sidoc, Cafeyn) envoyait chaque fiche par e-mail ; la routine recopiait chaque message depuis Gmail (connecteur) dans `out/D/articles/gmail/*.json`, puis lançait `brief:articles`. Pour 150 fiches, c'est environ 750 000 caractères lus puis réécrits par le modèle avant la rédaction : beaucoup de jetons pour une copie mécanique. Désormais l'agent dépose chaque fiche par HTTP dans Supabase, et `brief:articles` relève les dépôts lui-même, avec la clé service déjà dans `.env`.

## Décisions

| Sujet | Décision |
|---|---|
| Clé de l'agent | **Clé publique** du projet (`sb_publishable_…`) seulement. Elle est livrée avec l'appli web, donc publique : la RLS seule ne doit permettre à personne d'insérer une fiche (sinon n'importe qui pourrait empoisonner le brief). |
| Écriture | Par la seule fonction `public.deposer_fiche(p_token, p_date, p_subject, p_body) returns jsonb`, `security definer`, `set search_path = ''`, exécutable par `anon` et `authenticated`, gardée par un **jeton de dépôt**. |
| Jeton | 32 octets aléatoires (64 caractères hexadécimaux). Clair dans Vault (`DEPOT_FICHES_TOKEN`), donné à l'agent par le canal sécurisé de Naïm ; dans la base, seulement son empreinte SHA-256 (`private.app_settings`, clé `depot_fiches_token_sha256`). Empreinte absente, vide ou mal formée : tout est refusé. Jeton de moins de 32 caractères : refusé. Comparaison des 32 octets des deux empreintes par un OU des XOR, sans sortie anticipée. Jamais écrit dans `.env`, jamais lu par la routine. |
| Table | `public.fiches_abonnes` (`id`, `date`, `subject`, `body`, `sha256`, `received_at`, `status` `accepted`/`rejected`, `errors`), unique (`date`, `sha256`). RLS active, **aucune politique**, aucun droit pour `anon`, `authenticated` ni `PUBLIC` ; `service_role` a tout. Les lectures publiques de 0005 portent sur six tables nommées : elles ne la couvrent pas (test). |
| Contrôles SQL | Jeton ; argument manquant ; objet ≤ 300 caractères, corps ≤ 60 000 ; `p_date` dans [aujourd'hui − 1, aujourd'hui + 2], heure de Paris ; 300 lignes par date (verrou consultatif par date). Puis `private.fiche_errors` : objet `[DB-article] D · <Source> · <Titre>` avec D = `p_date` (jamais « bilan ») ; en-tête de huit clés comme `parse.ts` (première erreur d'en-tête bloquante), `---`, texte non vide, `Date` valide et ≤ D, `Langue`, `Rubrique`, `Complet`, `URL` https ou mot d'accès. Un test vérifie, cas par cas, que `fiche_errors` accepte exactement ce que `parseSubject` et `parseArticleText` acceptent. |
| Réponse | `{ ok, id, status, duplicate, errors }`. Refus avant rangement (jeton, taille, date, plafond) : `id: null`, rien n'est écrit. Objet ou en-tête faux : ligne rangée en `rejected` avec ses raisons (visible dans le bilan). Upsert sur (`date`, `sha256`) : redéposer le même corps rend la même ligne, `duplicate: true`. |
| Verdict final | `brief:articles` (TypeScript) reste l'autorité : média, URL, accès, doublons, plafonds par rubrique et par édition. Écrit dans le kit et dans la migration. |
| Bilan | `public.bilan_fiches(p_token, p_date)` : `total`, `accepted`, `rejected`, `plafond`, `par_langue` (acceptées par `Langue` et `Rubrique` de l'en-tête) et les 50 derniers `refus`. Plus de message « bilan » : un dépôt « bilan » est refusé. |
| Relève | `public.fiches_du_jour(p_date, p_offset, p_limit)`, clé service seulement : fiches acceptées par ordre de réception, pages de 1 à 50 (le pipeline demande 25 : 25 × 60 000 caractères tiennent sous `MAX_RPC_BYTES`), plus le nombre de refus. `pipeline/articles/supabase-source.ts` relit toutes les pages par le client Supabase borné (`createSupabaseClient`), écrit `out/D/articles/supabase/<id>.json` au format Gmail (`id`, `from` = `sender`, `subject`, `date` = `received_at`, `text` = corps), puis lance `runArticles` avec l'origine `supabase` : analyseur, plafonds, index et R1 inchangés. |
| Garde d'origine | Pour ce canal, le jeton remplace `in:sent` (et la vérification SENT, sans objet). `articles-report.json` porte `origin` (`gmail` ou `supabase`) et `deposits` ; la CLI affiche « origine : dépôts Supabase (garde : jeton de dépôt) … » ou « origine : Gmail … (garde : in:sent et expéditeur) ». |
| Origine par défaut | Mode abonnés : Supabase ; mode classique : Gmail (étapes classiques inchangées). `--from-supabase` et `--from-gmail-dir` forcent l'une ou l'autre (les deux ensemble : code 2). |
| Routine | `ROUTINE.md`, étape 5 bis : en mode abonnés, **ne pas lire Gmail**, seulement `npm run brief:articles -- --date D` ; code 2 : continuer avec les flux de secours, jamais Gmail à la place. Mode classique : texte Gmail d'avant. Gmail reste un secours manuel (`docs/setup-articles.md`, §2). |
| Kit | Prompt §7 réécrit (point d'appel, en-têtes, corps JSON, idempotence, limites, réponse, exemples `curl` et Python `urllib`, `bilan_fiches`, secours e-mail), §10 (bilan par `bilan_fiches`), §11 (`--deposer`). `valider-fiche.py --deposer` (contrôle, puis dépôt, réponse affichée) et `--bilan`, bibliothèque standard, variables `DEPOT_FICHES_TOKEN` et `SUPABASE_PUBLISHABLE_KEY`. |
| `env:check` | Rien de nouveau : le pipeline utilise `SUPABASE_URL` et `SUPABASE_SERVICE_ROLE_KEY`. |
| Configuration | `sources.json` reste `"classique"`, `articles.json` reste `enabled: false` (test). |

## Commits

1. `feat(supabase)` : `0006_depot_fiches.sql` et ses tests PGlite (`pipeline/test/supabase/depot-fiches.test.ts`) ; `schema.test.ts` (neuf tables, deux fonctions ouvertes à `anon`).
2. `feat(articles)` : `supabase-source.ts`, origine dans `runArticles` et la CLI, tests avec le faux Supabase devant les vraies fonctions SQL.
3. `test(supabase)` : `fiche_errors` et `parse.ts`, même verdict.
4. `feat(agent-abonnes)` : `valider-fiche.py --deposer` et `--bilan`, testés devant un serveur HTTP local qui joue PostgREST sur PGlite.
5. `docs(agent-abonnes)` : prompt, README, modèle, exemple.
6. `docs` : `ROUTINE.md`, `setup-articles.md` (§7 : migration et jeton), `setup-supabase.md`, `env-from-vault.md`, `README.md`, ce plan, tests de documentation.

## À faire par Naïm

1. Appliquer `supabase/migrations/0006_depot_fiches.sql` (connecteur Supabase ou *SQL Editor*).
2. Exécuter la requête du jeton (`docs/setup-articles.md`, §7) : clair dans Vault, empreinte dans `private.app_settings`, rien d'affiché.
3. Donner à l'agent, par son canal sécurisé, la clé publique et `DEPOT_FICHES_TOKEN` ; lui donner le kit à jour (`docs/agent-abonnes/`).
4. Essai à blanc (`npm run brief:articles -- --date D --from-supabase --dry-run`), puis bascule en mode abonnés (`docs/setup-articles.md`, §6).

## Écarts

- **Fonction de relève en plus** : `fiches_du_jour` n'était pas demandée. Le client Supabase du pipeline ne parle qu'aux fonctions SQL (`rpc`) et au stockage ; une fonction réservée à la clé service garde ce principe (aucune lecture de table par PostgREST) et borne chaque réponse par la pagination.
- **Refus rangés** : seuls les refus d'objet ou d'en-tête sont rangés (`rejected`), pour que l'agent et Naïm les voient dans `bilan_fiches` ; les refus de jeton, de taille, de date et de plafond n'écrivent rien. Les lignes refusées comptent dans le plafond de 300.
- **Dernier dépôt gagnant** : redéposer le même corps avec un autre objet met à jour l'objet, le statut et les erreurs de la ligne, mais garde son heure de réception (l'ordre des plafonds ne change pas).
- **Jeton d'au moins 32 caractères** : refus d'un jeton trop court, même si son empreinte est enregistrée (protège d'un jeton faible posé à la main).
- **Bilan par langue, pas par édition** : l'édition d'une fiche en espagnol dépend du pays du média (liste blanche, TypeScript) ; la base compte par `Langue` et `Rubrique` de l'en-tête, et le kit le dit.
- **Pas de recollage des lignes pour un dépôt** : `unwrapMailLines` ne s'applique qu'aux e-mails ; un dépôt est relu mot pour mot.
- **Supabase injoignable** : `brief:articles` sort en code 2 (la routine continue sans fiche, sans Gmail) ; une relève déjà faite le même jour dans `articles/supabase/` est relue.
- **`valider-fiche.py`** : en plus de `--deposer`, `--bilan` ; il refuse une clé `sb_secret_…`, n'envoie que `apikey` et `Content-Type` (pas d'`Authorization`), et accepte `DEPOT_FICHES_URL` (https, ou http vers localhost) pour les essais. Il retire les lignes vides de tête et les blancs de fin du corps avant le dépôt.
- **Requête du jeton** : `extensions.gen_random_bytes` (pgcrypto, installé d'office par Supabase dans `extensions`) ; aucune migration n'en dépend (le test « aucune extension » reste vrai : `sha256()` est dans le cœur de Postgres). Repli documenté si pgcrypto manquait : deux `gen_random_uuid()` (244 bits).
- **Advisors** : un avertissement « security definer exécutable par anon » sur `deposer_fiche` et `bilan_fiches` est attendu ; `setup-supabase.md` le dit.
- **Plafonds de `articles.json`** inchangés (6 par rubrique et par édition, 150 par jour) : la garde de 300 dépôts par date n'est qu'un filet côté base.
