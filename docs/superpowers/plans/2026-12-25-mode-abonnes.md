# Mode abonnés : les fiches de l'agent abonné deviennent la source principale (25/12/2026)

Contexte : un agent IA de Naïm, sur son propre ordinateur, lit chaque matin Le Monde, Europresse, e-sidoc (le portail documentaire de l'école, et non « Eureka ») et Cafeyn (kiosque de presse et de magazines), et envoie une fiche d'analyse par article. Ces fiches peuvent être plusieurs dizaines par jour. Naïm veut en faire la source principale et couper les sources payantes ou instables, mais par **un seul interrupteur**, qu'il basculera après un essai.

## Décisions

| Sujet | Décision |
|---|---|
| Interrupteur | `pipeline/config/sources.json`, `"mode": "classique" \| "abonnes"`, livré `"classique"` (comportement d'avant). Lu par `npm run brief:sources -- --status` (première ligne « mode des sources : classique » ou « … : abonnés », toujours en code 0 ; un fichier illisible compte comme classique). |
| Mode abonnés | Fiches toujours lues (`enabled` de `articles.json` sans effet) ; `brief:collect` ne lance ni Exa, ni Webz, ni Google News, ni GDELT, ni TheNewsAPI (aucun appel, même avec les clés) ; étape newsletters sautée, `brief:newsletters` sort en code 0 sans rien écrire ; `env:check` ne donne `EXA_API_KEY` et `WEBZ_TOKEN` qu'en information. Le code des sources coupées est gardé. |
| Flux RSS de secours | 12 flux de `feeds.json` (`abonnes.rssBackup`) : FR France 24, RFI, franceinfo (titres), 20 Minutes (une) ; EN BBC News, NPR, The Guardian (world), PBS NewsHour ; ES Europa Press, 20minutos, elDiario.es, La Vanguardia. Médias publics ou gratuits, domaines `full` (ou `feed` pour feeds.bbci.co.uk), qui ont marché aux essais des 19-20/11 et 20/12. RTVE écarté : pas de flux valide (resté `meta`). |
| Plafonds | 6 fiches par rubrique et par édition (9 rubriques × 3 éditions), premières reçues gardées (en-tête Date du message, puis nom de fichier) ; garde de sécurité de 150 par jour ; 60 000 caractères par fiche et 1 Mo par message. Bornes du schéma : `maxPerRubric` 1 à 20, `maxPerDay` 1 à 300. L'ancien plafond Europresse disparaît. Chaque fiche écartée est dans `skipped` avec sa raison (`plafond de la rubrique (FR · eco : 6 fiches par édition)`, `plafond du jour (150 fiches)`). |
| Rubriques | `Rubrique: entreprise` → `ent` ; les neuf rubriques existent. |
| Édition d'une fiche | `Langue` : fr → FR, en → EN, es → ES si le pays du média est l'Espagne (liste blanche ou domaine `.es`), sinon FR avec un avertissement (R2). Média hors liste lu sur un portail sans URL : pays inconnu, l'édition suit la langue. |
| Canaux | `(via Europresse)`, `(via e-sidoc)` (ou `esidoc`), `(via Cafeyn)` ; `URL: europresse`, `e-sidoc`, `cafeyn` exige le même canal dans la Source. URL stable sur le domaine du journal : `?europresse=` (inchangé), `?esidoc=`, `?cafeyn=`. Liens de session `europresse.com`, `*.esidoc.fr`, `cafeyn.co` remplacés, avec un avertissement. |
| Médias inconnus | Tout média est accepté (voir ci-dessous). |
| Index | `out/D/articles/index.md` : une ligne par fiche, `- FR · eco · Les Échos · <titre> · 003-lesechos-fr.md` (`· titre + lien` pour une fiche incomplète), par édition puis par rubrique. La rédaction le lit d'abord, puis n'ouvre que les fiches retenues ; `brief:verify` lit toutes les fiches et jamais l'index. Fichiers numérotés sur trois chiffres. |
| Aucune fiche | Le brief est rédigé avec les flux de secours ; la notification ajoute « aucune fiche abonnés reçue ». En mode abonnés, « édition allégée » n'est signalée que pour une édition sans fiche complète. |

### Médias inconnus : choix

Trois cas, du plus sûr au plus ouvert :

1. **Média de la liste blanche** : nom, domaine et pays de la liste. Le catalogue passe d'environ 100 à 240 médias : 137 titres `meta` ajoutés (quotidiens nationaux et régionaux, hebdomadaires et magazines FR, BE, CH, CA ; presse US et GB ; presse espagnole nationale et régionale ; Project Syndicate), avec des alias (« The Sunday Times », « Le Journal du Dimanche »…). `meta` ne change rien à R1 pour la collecte.
2. **Hors liste, avec URL https d'origine** : clé = domaine enregistrable de l'URL, nom = Source.
3. **Hors liste, sans URL** (demande de Naïm, en cours de lot : « il devrait accepter n'importe quelle source ») : URL stable sur le **vrai domaine du portail**, `https://www.europresse.com/?doc=<id>&media=<slug>` (`www.esidoc.fr`, `www.cafeyn.co`), `id` = hachage du slug, du titre et de la date ; clé du média = slug du nom (`outletOf` le reconnaît : R3 compte chaque média à part) ; nom = Source, 60 caractères au plus.

Pourquoi : une clé générique (`presse.local`) n'est pas une URL https réelle et casserait le schéma, R2 et R3 ; deviner un domaine depuis un nom serait faux. Le catalogue couvre l'essentiel avec de vrais domaines et pays ; l'URL d'origine identifie sûrement un média inconnu ; le portail, enfin, donne une URL réelle et stable quand rien d'autre n'existe. Garde-fous : les portails ne sont jamais dans la liste blanche (test), donc une URL de portail n'est jamais lisible ailleurs (R1) ; elle ne compte comme lue que si une fiche complète du jour la porte ; en ES, R2 ne l'accepte (par sa langue) que si une fiche du jour la porte (`isSubscriberUrl`), sinon elle est retirée ; R5 et R6 inchangés.

## Commits

1. `feat(sources)` : `sources.json`, `pipeline/lib/sources-mode.ts`, `brief:sources -- --status`.
2. `feat(whitelist)` : catalogue de 137 titres, alias, table de `valider-fiche.py` régénérée.
3. `feat(articles)` : plafonds par rubrique et par édition, `entreprise`, e-sidoc et Cafeyn, médias hors liste par URL, édition, `index.md`, mode abonnés dans l'interrupteur ; kit de l'agent et `docs/setup-articles.md`.
4. `feat(articles)` : tout média accepté, même sans URL (URL stable du portail, slug) ; R2 ES par ce canal seulement.
5. `feat(sources)` : mode abonnés dans `brief:collect`, `env:check`, `brief:newsletters` et la notification.
6. `docs(routine)` : `ROUTINE.md` (tableau des deux modes, étape 1 bis, étape 5 conditionnelle, index avant la rédaction), `PROMPT.md`, `README.md`.
7. Ce plan.

## Écarts

- **Coût d'ingestion non résolu.** L'index limite ce que la rédaction lit, mais l'étape 5 bis fait toujours recopier chaque e-mail par la routine (connecteur Gmail → fichier) : 150 fiches de 5 000 caractères, c'est environ 750 000 caractères lus puis écrits avant la rédaction, plusieurs centaines de milliers de jetons. Le premier essai réel doit le mesurer ; leviers : baisser `maxPerRubric` (4 donne 108 fiches au plus), `maxPerDay`, ou demander à l'agent moins de fiches. Un transport sans recopie (Drive, dépôt) serait un autre lot.
- **Recherche Gmail :** « au plus 160 messages », page après page ; non vérifié avec le connecteur réel.
- **Sources coupées en mode abonnés :** TheNewsAPI était déjà désactivée ; Google News et GDELT sont coupés aussi alors qu'ils sont gratuits, comme demandé (« trucs par API … galèrent pour rien »).
- **Mode lu par `brief:collect` :** seulement quand le CLI passe `sourcesPath` (c'est le cas) ; `runCollect` sans ce chemin reste en mode classique, pour des tests hermétiques.
- **Notification :** le mode vient de `collect-report.json` (`mode`) ; sans rapport de collecte, elle suppose le mode classique.
- **Fichiers de fiche :** nouveaux champs d'en-tête (`listed`, `edition`, `via`, `rubricKey`) ; `europresse` (booléen) remplacé par `via`. Un dossier `articles/` d'un ancien passage serait rejeté par `brief:verify` (avec un avertissement) : `brief:articles` le réécrit de toute façon à chaque passage.
- **Kit :** `PROMPT-agent-abonnes.md` encourage 20 à 40 fiches FR, 10 à 25 EN et ES, les trois accès chaque jour, au moins 8 médias en FR et 5 en EN et ES, aucun média au-delà d'un quart des fiches d'une édition ; le §9 liste les noms acceptés, générés depuis `whitelist.json`.
- **Rien n'est activé :** `sources.json` reste `"classique"` et `articles.json` `"enabled": false`.

## Essai, puis bascule (pour Naïm)

1. Donner le kit `docs/agent-abonnes/` à jour à l'agent ; lui faire envoyer, pour la date D, une dizaine de fiches sur les trois éditions, au moins une par accès, dont un média hors liste sans URL, puis le bilan.
2. Dans une session Claude Code sur le dépôt : enregistrer les messages (`ROUTINE.md`, étape 5 bis) dans `out/D/articles/gmail/`, puis `npm run brief:articles -- --date D --dry-run` : chaque fiche listée avec édition, rubrique, média ; sinon la raison.
3. Répétition sans publication : passer localement `sources.json` à `"abonnes"` (sans commiter), `npm run brief:sources -- --status`, suivre `ROUTINE.md` étapes 1 à 7, puis `npm run brief:finish -- --date D --dry-run`. Vérifier `collect-report.json` (`mode: "abonnes"`, aucune requête Exa, Webz, Google News, GDELT, TheNewsAPI), `articles/index.md`, `verify-report.json`, la dernière ligne.
4. Concluant : `"mode": "abonnes"` dans `pipeline/config/sources.json`, commit, push sur la branche de la routine. Retour arrière : `"classique"`, commit, push.
