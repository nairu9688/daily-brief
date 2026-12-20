# Articles abonnés : Le Monde et Europresse par Gmail (20/12/2026)

**Objectif :** donner au brief des textes intégraux de grands médias `meta` (Le Monde, Les Échos, Le Figaro, El País…) que Naïm lit avec son accès d'école, sans que le pipeline se connecte à ces sites.

**Décisions de Naïm :** un agent qu'il supervise, dans son navigateur connecté, lui envoie chaque soir les articles choisis (un e-mail par article, de `nanigeek@gmail.com` à `nanigeek@gmail.com`, format fixé, 15 au plus dont 8 Europresse, plus un bilan). Il a pris en compte la question des droits. Le canal est livré **désactivé** ; il l'activera après un essai.

**Périmètre :** `pipeline/articles/**` (nouveau), `pipeline/config/articles.json` (nouveau), `pipeline/verify/{sources,verify-edition,run-verify}.ts`, `package.json` (`brief:articles`), tests, `ROUTINE.md` (étape 5 bis), `pipeline/editorial/PROMPT.md`, `README.md`, `docs/setup.md`, `docs/setup-articles.md` (nouveau), feuille de route. Ni `design/`, ni `reference/`, ni `fixtures/brief-2026-11-06.json`, ni le schéma, ni l'appli web.

## Tâches

- [x] **1. Configuration** (`articles.json`, `pipeline/articles/config.ts`). `enabled: false`, `sender`, `gmailLabel`, `maxPerDay` (15 au plus par schéma), `maxEuropresse` (8 au plus), `maxTextChars` (60 000), `outletAliases`. `articlesSwitch()` : une configuration illisible compte comme éteinte.
- [x] **2. Lecture d'un message** (`parse.ts`). Sujet `[DB-article] AAAA-MM-JJ · <Source> · <Titre>` ou `· bilan` ; en-tête strict (les huit clés, une fois chacune, aucune autre, valeurs de la liste, `Date` AAAA-MM-JJ, `URL` https ou `europresse`), ligne `---`, texte non vide. Fins de ligne CRLF → LF et lignes vides autour du texte retirées ; rien d'autre n'est touché. Média : nom sans « (via Europresse) » cherché dans les noms et domaines de la liste blanche, puis les alias ; identité normalisée (`outletOf`).
- [x] **3. `brief:articles`** (`run-articles.ts`, `cli.ts`). Expéditeur exactement `sender` (adresse entre chevrons, casse ignorée) ; `labelIds`, s'il est enregistré, doit contenir `SENT` ; date du sujet = D ; `Date` de l'article pas après D ; message de 1 Mo au plus, texte de `maxTextChars` au plus (jamais tronqué) ; URL d'origine dans la liste blanche et du même média que la Source ; doublons (URL normalisée, ou média + titre) ; plafonds 8 Europresse puis 15, dans l'ordre des fichiers. Écrit `articles/<nn>-<média>.md` (en-tête `clé: <JSON>`, puis le texte) et `articles-report.json` (`written`, `skipped`, `bilan`, `issues`). Interrupteur à off : rien n'est écrit, pas même le ménage des anciens `.md`. `--dry-run` : tout est lu et contrôlé, interrupteur ou non, rien n'est écrit. `--status` : « articles abonnés : activés | désactivés ».
- [x] **4. R1** (`sources.ts`, `verify-edition.ts`, `run-verify.ts`). `inSubscriberArticle(url)` : article `complete: true` du jour, relu dans `articles/*.md` (en-tête exact, URL https de la liste blanche, même média que la clé `outlet`). `enforceReadFull` l'accepte comme un domaine `full`, même pour un domaine `meta`. Son texte sert aux citations (R5) et aux chiffres (R6). `complete: false` : rien n'est indexé. Interrupteur à off (ou configuration illisible, avec un avertissement R1) : `articles/` n'est pas lu.
- [x] **5. Citations Europresse.** Voir ci-dessous.
- [x] **6. Tests.** `pipeline/test/articles/run-articles.test.ts` (20 tests : format, sujet, en-tête mal formé, expéditeur, envoyés, date, Complet non, plafonds, doublons, taille, média inconnu, injection, interrupteur, essai à blanc, CLI), `pipeline/test/verify/subscriber-articles.test.ts` (3 : relecture stricte, lemonde.fr `meta` lu par ce canal seulement, URL stable Europresse), répétition hors ligne (`rehearsal.test.ts`, 3 de plus : interrupteur à on, à off avec et sans dossier laissé, messages refusés), `docs.test.ts` (3). Total : 1253 tests (29 de plus), `npm run typecheck` propre.
- [x] **7. Documentation.** `ROUTINE.md` (étape 5 bis, tableau des codes, budget de temps), `PROMPT.md` (entrées, §2 « Articles abonnés »), `docs/setup-articles.md`, `README.md`, `docs/setup.md` (étape 15), feuille de route (§6).

## Citations Europresse

`SourceRef.url` exige une URL http(s) (`UrlSchema`), et R2 (pays), R3 (nom, part du média) et l'affichage lisent tous le média dans l'URL. Trois options :

1. une URL `nouveau.europresse.com` : liée à la session (lien mort pour le lecteur) et média `europresse.com`, inconnu de la liste blanche : il aurait fallu changer `outletOf`, `countryOf` et `displayOutlet` ;
2. une URL `dailybrief:` ou `urn:` : refusée par le schéma ;
3. **retenue : une URL stable sur le domaine du journal**, `https://<domaine canonique>/?europresse=<id>`, `<id>` = 12 premiers caractères hexadécimaux du SHA-256 de « domaine, titre (NFKC, minuscules, espaces fusionnées), date de l'article ». Le lien ouvre la page d'accueil du journal ; R2, R3 et le nom affiché sont ceux du journal sans rien changer au contrôle ; le même article donne la même URL d'un passage à l'autre ; la requête survit à `normalizeUrl` (le fragment, lui, serait retiré).

Règles : `URL: https://…` du journal → cette URL ; `URL: europresse` → l'URL stable ; un lien `europresse.com` donné par l'agent → l'URL stable, avec un avertissement ; `URL: europresse` pour une source sans « Europresse » → refusé. R1 reste strict : l'URL stable ne compte comme lue que si un article complet du jour la porte (test : citée sans article, elle reste « titre + lien »).

## Écarts

- **Interrupteur dans un fichier dédié** (`pipeline/config/articles.json`), pas dans `collect.json` : le canal ne touche pas la collecte, et son schéma (expéditeur, plafonds, alias) n'a rien à faire dans celui de `brief:collect`.
- **`--status` plutôt qu'une lecture de JSON par la routine** : une commande qui affiche une phrase fixe, toujours en code 0, est plus sûre qu'une lecture libre ; la routine peut quand même lire le fichier.
- **« Message hors envoyés »** : la garde principale est la requête `in:sent` de la routine (documentée dans `ROUTINE.md` et testée dans `docs.test.ts`). Défense en profondeur : `labelIds`, s'il est enregistré, doit contenir `SENT` ; absent, rien n'est exigé (on ne sait pas encore si le connecteur le donne). Le test hors ligne ne peut pas vérifier la requête Gmail elle-même.
- **Ordre des clés de l'en-tête libre**, présence et unicité strictes : un agent qui inverse deux lignes ne perd pas l'article ; une clé en trop, absente ou vide le fait ignorer.
- **Date de l'article** : seulement « pas après D » (pas de borne basse) ; un article de fond de l'avant-veille reste utile.
- **URL d'origine hors liste blanche refusée**, même avec une Source connue : sinon un article « Le Monde » pourrait faire lire un domaine quelconque. Une Source inconnue avec une URL de la liste blanche est gardée, identifiée par l'URL, avec un avertissement.
- **Texte trop long ignoré, pas tronqué** : tronquer serait retoucher le texte.
- **Pas de contrôle d'âge du message** (`date` Gmail) comme pour les newsletters : la date du sujet doit être D et la requête se limite à `newer_than:2d`.
- **Fins de ligne** : CRLF ramené à LF, lignes vides de tête et de fin retirées ; c'est la seule transformation du texte. Si le connecteur coupe les lignes à 76 caractères, une citation à cheval sur deux lignes ne sera pas retrouvée par R5 (qui lit ligne à ligne) : à vérifier à l'essai.
- **Interrupteur non figé par un test** : un test qui exigerait `enabled: false` casserait le jour où Naïm l'active ; le test du dépôt vérifie seulement l'adresse et les plafonds.
- **Site lisible sans connexion** (`0005_public_read.sql`) : les citations d'articles abonnés y paraissent ; Naïm a dit que le site n'est pas référencé et partagé avec un ami du même accès, et a pris en compte les droits.
- **Tests écrits avant le code module par module** ; la répétition hors ligne a été étendue après le contrôle R1.

## À surveiller à l'essai et au premier passage

- Ce que le connecteur Gmail donne vraiment : `plaintextBody` (lignes coupées ou non, encodage du « · » dans le sujet), `labelIds`, l'adresse From telle qu'écrite.
- `articles-report.json` : `skipped` (raisons), `bilan`, nombre d'articles Europresse.
- `verify-report.json` : aucune source d'article abonné ne doit passer en « titre + lien » ; bilan R3 FR et ES (Le Monde ou Les Échos ne doivent pas dépasser 30 %).
- Le temps de l'étape 5 bis (quinze messages à lire et recopier) dans le budget de 5 minutes partagé avec les newsletters, et la part du quota Claude.
