# Kit de l'agent abonné (fiches d'analyse)

Naïm a, par son école, un accès à Le Monde, à Europresse, à e-sidoc (le portail documentaire de l'école) et à Cafeyn (kiosque de presse et de magazines). Un agent IA qui travaille sur son propre ordinateur lit chaque matin de nombreux articles dans ces accès et **dépose**, pour chacun, une **fiche d'analyse** dans la base Supabase du Daily Brief, par un appel HTTP (fonction `deposer_fiche`, depuis le 25/12/2026 ; avant : un e-mail). En mode « abonnés » (`pipeline/config/sources.json`), ces fiches sont la source principale du brief. Ses conditions d'utilisation lui interdisent de reproduire un article payant : il n'envoie donc jamais le texte, mais une analyse structurée (faits, chiffres exacts, une à trois citations courtes, positions, contexte, divergences, résumé dans ses mots).

Le format de la fiche est **celui que `brief:articles` lit déjà** ([`docs/setup-articles.md`](../setup-articles.md), §3) : même objet (`p_subject`), même en-tête de huit clés et même ligne `---` (`p_body`). Seul change le transport : un appel HTTP au lieu d'un e-mail, et `brief:articles` relève les dépôts lui-même, sans que la routine lise Gmail (beaucoup moins de jetons de modèle pour 150 fiches).

## Ce qu'il faut à l'agent

| Il a demandé | Réponse |
|---|---|
| URL du projet | `https://bgpklngqcjdiphqzmtoz.supabase.co` |
| « Table » et schéma | Pas d'accès direct aux tables : une seule fonction, `POST /rest/v1/rpc/deposer_fiche`, en-tête `X-Depot-Token: <jeton>`, corps JSON `{"p_date", "p_subject", "p_body"}` (`p_token` dans le corps accepté en secours ; prompt, §7). La table privée derrière, `public.fiches_abonnes`, n'est ni lisible ni modifiable avec sa clé. |
| Mode d'écriture | Un appel par article ; idempotent (même `p_body` pour la même date : une seule fiche, `"duplicate": true`). Réponse `{ok, id, status, duplicate, errors}`. Vérification : `bilan_fiches` (prompt, §7.5). |
| Type de clé | La **clé publique** (`sb_publishable_…`) en en-tête `apikey`, **plus** un jeton de dépôt, en en-tête `X-Depot-Token` (voie principale ; `p_token` dans le corps en secours). Jamais une clé secrète. |

La clé publique et le jeton sont donnés **par Naïm, par le canal sécurisé de l'agent** (variables `SUPABASE_PUBLISHABLE_KEY` et `DEPOT_FICHES_TOKEN`). Le jeton est créé une fois ([`docs/setup-articles.md`](../setup-articles.md), §7) : son clair est rangé dans Vault (`DEPOT_FICHES_TOKEN`), seule son empreinte est dans la base ; il n'est jamais écrit dans `.env` ni dans le dépôt. La clé publique, elle, est livrée avec l'appli web : sans jeton, elle ne permet de déposer aucune fiche. La routine compte la fiche comme texte lu (R1) ; les citations (R5) et les chiffres (R6) du brief ne peuvent donc venir que de la fiche.

## Les fichiers

| Fichier | À quoi il sert |
|---|---|
| [`PROMPT-agent-abonnes.md`](PROMPT-agent-abonnes.md) | La consigne complète de l'agent : rôle, horaire, volume (6 fiches au plus par rubrique et par édition), choix des articles, méthode d'analyse, format exact du dépôt (appel, corps JSON, réponse, exemples curl et Python), citations, bilan, liste de contrôle. À coller tel quel. |
| [`regles-editoriales-resume.md`](regles-editoriales-resume.md) | Les règles R1 à R13 et les neuf rubriques du brief, réduites à ce qui compte pour choisir et écrire les fiches. |
| [`modele-fiche.md`](modele-fiche.md) | Le gabarit vierge d'une fiche (objet et corps). |
| [`exemple-fiche.md`](exemple-fiche.md) | Un exemple complet, **fictif**, au format exact. |
| [`valider-fiche.py`](valider-fiche.py) | Contrôle d'un brouillon (Python 3, bibliothèque standard) : objet, en-tête (les mêmes règles que `pipeline/articles/parse.ts`), médias acceptés, taille, fraîcheur (article paru avant D-2 signalé), sections, citations (dont le verbe d’attribution dans la langue de la fiche : a déclaré, said, dijo), chiffres ; puis, avec `--deposer`, dépôt par `deposer_fiche` et réponse affichée ; `--bilan` pour les comptes du jour. Sans ces deux options, aucun accès réseau. |

`pipeline/test/articles/agent-kit.test.ts` garde le kit d'accord avec le dépôt : l'exemple passe `brief:articles`, R5 et R6 ; `valider-fiche.py` rend le même verdict que `brief:articles` sur une trentaine de cas d'en-tête ; sa table des médias est celle de `whitelist.json` et des alias de `articles.json` ; chaque nom de média du prompt est reconnu. `pipeline/test/articles/agent-depot.test.ts` fait déposer l'exemple par le script, devant les vraies fonctions SQL de `supabase/migrations/0006_depot_fiches.sql` et `0007_jeton_entete.sql` (jeton en en-tête). Après un ajout dans `whitelist.json` ou dans `outletAliases`, mettre à jour la table `DOMAINS` / `ALIASES` du script (et, si besoin, la liste du §9 du prompt) : le test le signale.

## Donner le kit à l'agent

1. Copier le dossier `docs/agent-abonnes/` sur l'ordinateur de l'agent (ou lui donner les cinq fichiers).
2. Lui donner **`PROMPT-agent-abonnes.md`** comme consigne de mission, en lui indiquant où sont les quatre autres fichiers.
3. Vérifier avec lui qu'il a accès à Le Monde, Europresse, e-sidoc et Cafeyn, et lui donner par son canal sécurisé la clé publique du projet (`SUPABASE_PUBLISHABLE_KEY`, *Project Settings → API Keys*) et le jeton de dépôt (`DEPOT_FICHES_TOKEN`, lu dans Vault) ; jamais une clé secrète.
4. Vérifier que Python 3 est installé (`python3 --version`) pour `valider-fiche.py` ; sinon, l'agent suit la liste de contrôle du §11 du prompt à la main et dépose avec `curl` (§7.4).
5. Planifier l'agent chaque jour pour qu'il ait fini **avant 05:00** (la routine démarre à 05:13), ou la veille au soir.
6. Lui faire déposer une fiche d'essai et appeler `bilan_fiches` (§7.5) : `accepted` doit valoir 1.

## Essai, puis activation

Deux réglages, tous deux livrés éteints :

- `pipeline/config/sources.json`, **`"mode": "classique"`** : le comportement d'avant (collecte complète, newsletters). En `"abonnes"`, les fiches sont toujours lues et deviennent la source principale ; la collecte payante ou instable est coupée.
- `pipeline/config/articles.json`, **`"enabled": false`** : en mode classique, les fiches sont ignorées tant qu'il l'est.

**Ne rien activer avant l'essai.**

1. Appliquer `supabase/migrations/0006_depot_fiches.sql` et créer le jeton ([`docs/setup-articles.md`](../setup-articles.md), §7). Faire tourner l'agent un matin avec une dizaine de fiches couvrant les trois éditions, au moins une par accès (Le Monde, Europresse, e-sidoc, Cafeyn), puis `bilan_fiches`.
2. Suivre l'essai à blanc de [`docs/setup-articles.md`](../setup-articles.md), §4 : `npm run brief:articles -- --date D --from-supabase --dry-run` relève les dépôts du jour et les contrôle sans rien écrire. Chaque fiche doit apparaître dans la liste des fiches écrites, avec son édition et sa rubrique ; sinon, la raison du refus est affichée.
3. Une fois l'essai réussi, et seulement sur décision de Naïm, passer `pipeline/config/sources.json` à `"mode": "abonnes"`, commiter et pousser sur la branche que lit la routine. `npm run brief:sources -- --status` doit alors afficher « mode des sources : abonnés », et `npm run brief:articles -- --status` « articles abonnés : activés (mode abonnés) ».

## Limites connues

- Europresse, e-sidoc et Cafeyn ont un chemin « sans URL » (`URL: europresse`, `e-sidoc`, `cafeyn`) : `brief:articles` donne à la fiche une URL stable sur le domaine du journal (`https://<domaine>/?europresse=<id>`, `?esidoc=`, `?cafeyn=`), quand le média est dans la liste. Tout autre média est accepté : avec l'URL d'origine, il est identifié par son domaine ; sans URL, il reçoit une URL stable sur le portail (`https://www.cafeyn.co/?doc=<id>&media=<slug>`), sa clé est le slug de son nom et son édition suit sa langue.
- Volume : depuis le dépôt Supabase, la routine ne recopie plus rien ; `brief:articles` relève les fiches (300 au plus par date, par pages de 25) et la rédaction lit d'abord `index.md`, puis seulement les fiches retenues. Les plafonds `maxPerRubric` et `maxPerDay` de `articles.json` restent la limite de ce qui est gardé.
- Un dépôt n'est passé par aucun client mail : son texte est gardé tel quel (le recollage des lignes repliées par Gmail, `unwrapMailLines`, ne s'applique qu'au secours par e-mail). L'agent écrit une ligne par paragraphe et une ligne vide entre deux paragraphes.
- Les contrôles de `deposer_fiche` sont un miroir réduit de `brief:articles` (objet, huit clés, valeurs permises, dates) : une fiche acceptée au dépôt peut encore être écartée à 05:13 (média, URL, doublon, plafond), avec sa raison dans `articles-report.json`.
- Rien ne prouve mécaniquement qu'une citation de la fiche est exacte : le contrôle vérifie que le brief reprend la fiche, pas que la fiche reprend l'article. D'où la règle du copier-coller.
