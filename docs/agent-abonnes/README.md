# Kit de l'agent abonné (fiches d'analyse)

Naïm a, par son école, un accès à Le Monde, à Europresse, à e-sidoc (le portail documentaire de l'école) et à Cafeyn (kiosque de presse et de magazines). Un agent IA qui travaille sur son propre ordinateur lit chaque matin de nombreux articles dans ces accès et envoie, pour chacun, une **fiche d'analyse** par e-mail. En mode « abonnés » (`pipeline/config/sources.json`), ces fiches sont la source principale du brief. Ses conditions d'utilisation lui interdisent de reproduire un article payant : il n'envoie donc jamais le texte, mais une analyse structurée (faits, chiffres exacts, une à trois citations courtes, positions, contexte, divergences, résumé dans ses mots).

Le format de l'e-mail est **celui que `brief:articles` lit déjà** ([`docs/setup-articles.md`](../setup-articles.md), §3) : même objet, même en-tête de huit clés, même ligne `---`. Seul change ce qui suit `---` : une fiche au lieu du texte intégral. La routine compte la fiche comme texte lu (R1) ; les citations (R5) et les chiffres (R6) du brief ne peuvent donc venir que de la fiche.

## Les fichiers

| Fichier | À quoi il sert |
|---|---|
| [`PROMPT-agent-abonnes.md`](PROMPT-agent-abonnes.md) | La consigne complète de l'agent : rôle, horaire, volume (6 fiches au plus par rubrique et par édition), choix des articles, méthode d'analyse, format exact de l'e-mail, citations, bilan, liste de contrôle. À coller tel quel. |
| [`regles-editoriales-resume.md`](regles-editoriales-resume.md) | Les règles R1 à R13 et les neuf rubriques du brief, réduites à ce qui compte pour choisir et écrire les fiches. |
| [`modele-fiche.md`](modele-fiche.md) | Le gabarit vierge d'un e-mail (objet et corps), et celui du bilan. |
| [`exemple-fiche.md`](exemple-fiche.md) | Un exemple complet, **fictif**, au format exact. |
| [`valider-fiche.py`](valider-fiche.py) | Contrôle d'un brouillon avant envoi (Python 3, bibliothèque standard, sans réseau) : objet, en-tête (les mêmes règles que `pipeline/articles/parse.ts`), médias acceptés, taille, sections, citations, chiffres. |

`pipeline/test/articles/agent-kit.test.ts` garde le kit d'accord avec le dépôt : l'exemple passe `brief:articles`, R5 et R6 ; `valider-fiche.py` rend le même verdict que `brief:articles` sur une trentaine de cas d'en-tête ; sa table des médias est celle de `whitelist.json` et des alias de `articles.json` ; chaque nom de média du prompt est reconnu. Après un ajout dans `whitelist.json` ou dans `outletAliases`, mettre à jour la table `DOMAINS` / `ALIASES` du script (et, si besoin, la liste du §9 du prompt) : le test le signale.

## Donner le kit à l'agent

1. Copier le dossier `docs/agent-abonnes/` sur l'ordinateur de l'agent (ou lui donner les cinq fichiers).
2. Lui donner **`PROMPT-agent-abonnes.md`** comme consigne de mission, en lui indiquant où sont les quatre autres fichiers.
3. Vérifier avec lui qu'il a accès à Le Monde, Europresse, e-sidoc, Cafeyn et Gmail (compte `nanigeek@gmail.com`).
4. Vérifier que Python 3 est installé (`python3 --version`) pour `valider-fiche.py` ; sinon, l'agent suit la liste de contrôle du §11 du prompt à la main.
5. Planifier l'agent chaque jour pour qu'il ait fini **avant 05:00** (la routine démarre à 05:13), ou la veille au soir.
6. Créer le filtre Gmail de [`docs/setup-articles.md`](../setup-articles.md), §2 (rangement seulement).

## Essai, puis activation

Deux réglages, tous deux livrés éteints :

- `pipeline/config/sources.json`, **`"mode": "classique"`** : le comportement d'avant (collecte complète, newsletters). En `"abonnes"`, les fiches sont toujours lues et deviennent la source principale ; la collecte payante ou instable est coupée.
- `pipeline/config/articles.json`, **`"enabled": false`** : en mode classique, les fiches sont ignorées tant qu'il l'est.

**Ne rien activer avant l'essai.**

1. Faire tourner l'agent un matin avec une dizaine de fiches couvrant les trois éditions, au moins une par accès (Le Monde, Europresse, e-sidoc, Cafeyn), puis le bilan.
2. Suivre l'essai à blanc de [`docs/setup-articles.md`](../setup-articles.md), §4 : enregistrer les messages dans `out/D/articles/gmail/`, puis lancer `npm run brief:articles -- --date D --dry-run`. Chaque fiche doit apparaître dans la liste des fiches écrites, avec son édition et sa rubrique ; sinon, la raison du refus est affichée.
3. Une fois l'essai réussi, et seulement sur décision de Naïm, passer `pipeline/config/sources.json` à `"mode": "abonnes"`, commiter et pousser sur la branche que lit la routine. `npm run brief:sources -- --status` doit alors afficher « mode des sources : abonnés », et `npm run brief:articles -- --status` « articles abonnés : activés (mode abonnés) ».

## Limites connues

- Europresse, e-sidoc et Cafeyn ont un chemin « sans URL » (`URL: europresse`, `e-sidoc`, `cafeyn`) : `brief:articles` donne à la fiche une URL stable sur le domaine du journal (`https://<domaine>/?europresse=<id>`, `?esidoc=`, `?cafeyn=`), quand le média est dans la liste. Tout autre média est accepté : avec l'URL d'origine, il est identifié par son domaine ; sans URL, il reçoit une URL stable sur le portail (`https://www.cafeyn.co/?doc=<id>&media=<slug>`), sa clé est le slug de son nom et son édition suit sa langue.
- Volume : la routine recopie chaque e-mail depuis Gmail ; 150 fiches de 5 000 caractères, c'est environ 750 000 caractères lus puis écrits par la routine avant la rédaction. Si un passage est trop long ou trop coûteux, baisser `maxPerRubric` ou `maxPerDay` dans `articles.json`, ou demander à l'agent moins de fiches par rubrique.
- Les lignes repliées par Gmail (texte brut, vers 76 caractères) sont recollées par `brief:articles` (`unwrapMailLines`, `pipeline/articles/parse.ts`) : une ligne de 50 à 80 caractères suivie, sans ligne vide, d'une ligne qui n'ouvre pas un nouvel élément de liste. L'agent écrit de toute façon une ligne par paragraphe et une ligne vide entre deux paragraphes.
- Rien ne prouve mécaniquement qu'une citation de la fiche est exacte : le contrôle vérifie que le brief reprend la fiche, pas que la fiche reprend l'article. D'où la règle du copier-coller.
