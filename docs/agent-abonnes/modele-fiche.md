# Modèle vierge d'une fiche d'analyse

Une fiche par article, déposée par l'appel `deposer_fiche` (`PROMPT-agent-abonnes.md`, §7). Copier le bloc ci-dessous dans un fichier `brouillon.txt`, remplacer **chaque** `<…>` (chevrons compris), contrôler avec `python3 valider-fiche.py brouillon.txt --date <D>`, puis déposer avec `python3 valider-fiche.py brouillon.txt --date <D> --deposer`.

- **Objet** (`p_subject`) : la première ligne, sans le mot « Objet: ».
- **Corps** (`p_body`) : tout le reste, à partir de `Source:`, en texte simple.
- Pas de ligne vide ni d'espace avant les clés de l'en-tête ; les huit clés, chacune une fois, puis une ligne `---` seule.
- Une ligne par paragraphe ou par élément de liste, et une ligne vide entre deux paragraphes. Ne coupez jamais vous-même une phrase sur deux lignes.
- Écrivez la fiche dans la langue de l'article (`Langue`), **verbe d'attribution des citations compris** : « a déclaré » / « selon » en `fr`, « said » / « according to » en `en`, « dijo » / « según » en `es` (« "We will not back down," said Keir Starmer, Prime Minister. » ; « « No vamos a ceder », dijo Pedro Sánchez, presidente del Gobierno. »). Jamais « a déclaré » après une citation anglaise ou espagnole : `valider-fiche.py` le signale.
- Orateur : son nom d'abord, puis sa fonction après une virgule (« Vitali Klitschko, maire de Kiev ») ; le contrôle cherche le nom de famille à côté de la citation, pas la fonction.
- Ne laissez aucune section vide : écrivez « Aucun. », « Aucune citation exacte retenue. » ou « Rien de nouveau. ».

Valeurs permises :

| Clé | Valeur |
|---|---|
| `Source` | Nom du média tel que dans la liste du prompt (« Le Monde », « The New York Times »…) ; lu sur Europresse : « <Média> (via Europresse) » ; sur e-sidoc (portail documentaire de l'école) : « <Média> (via e-sidoc) » ; sur Cafeyn (kiosque) : « <Média> (via Cafeyn) ». Un média absent de la liste est accepté : son nom exact, avec de préférence l'URL `https://` d'origine |
| `Titre` | Titre exact de l'article |
| `Auteur` | Auteur(s), ou `non indiqué` |
| `Date` | Date de parution, `AAAA-MM-JJ`, jamais après la date de l'objet |
| `Langue` | `fr`, `en` ou `es` (langue de l'article) |
| `URL` | URL `https://` de l'article sur le site du journal ; sinon le nom de l'accès : `europresse`, `e-sidoc` ou `cafeyn` (le même que dans la Source). Jamais un lien `europresse.com`, `esidoc.fr` ou `cafeyn.co` |
| `Rubrique` | `politique`, `international`, `économie`, `entreprise`, `droit`, `tech`, `environnement`, `culture` ou `sport` (`entreprise` : une entreprise ou un secteur, management ; `économie` : la conjoncture) |
| `Complet` | `oui` si la fiche est faite d'après l'article entier ; `non` si seuls le titre et le chapô étaient accessibles |

```text
Objet: [DB-article] <AAAA-MM-JJ du brief> · <Source> · <Titre exact>

Source: <Source>
Titre: <Titre exact>
Auteur: <Auteur(s) ou non indiqué>
Date: <AAAA-MM-JJ de parution>
Langue: <fr | en | es>
URL: <https://… ou europresse, e-sidoc, cafeyn>
Rubrique: <politique | international | économie | entreprise | droit | tech | environnement | culture | sport>
Complet: <oui | non>
---
## Lecture

Type de papier : <analyse | enquête | décryptage | entretien | reportage | tribune | éditorial | portrait>.

Lu : <article entier | titre et chapô seulement>, sur <lemonde.fr | Europresse | e-sidoc | Cafeyn>.

Longueur : environ <N> mots.

## Résumé

<4 à 8 phrases dans vos propres mots : qui, quoi, où, quand, pourquoi c'est important. Tout nombre écrit ici figure aussi dans Chiffres clés.>

## Faits clés

- <fait vérifiable, attribué si nécessaire>
- <fait>

## Chiffres clés

- <valeur exacte avec son unité, telle qu'écrite dans l'article> · <ce que mesure le chiffre, périmètre> · <date ou période> · <qui donne le chiffre, cité par l'article>
- <valeur> · <ce que c'est> · <date ou période> · <source>

## Citations

« <citation exacte, 30 mots au plus, recopiée de l'article> », <a déclaré | said | dijo> <Prénom Nom>, <fonction>.

« <deuxième citation exacte, facultative> », <selon | according to | según> <Prénom Nom>, <fonction>.

## Acteurs et positions

- <acteur (nom, fonction)> : <position, dans vos mots>
- <acteur> : <position>

## Contexte

<2 à 4 phrases : ce qu'il faut savoir pour comprendre.>

## Nouveau par rapport à la veille

<ce que l'article apporte de neuf, ou Rien de nouveau.>

## Divergences et points contestés

- <point contesté, ou écart de chiffres avec un autre média lu ce matin : même mesure, même périmètre ?>

## Angle prépa ECT

<matière (Éco-droit, Management, Culture générale, Anglais LV1, Espagnol LV2) : notion du programme ; ou Aucun.>

## Limites de la fiche

<ce qui manque, ce qui est incertain, ce qui n'a pas pu être lu.>
```

Pas de fiche « bilan » à déposer : en fin de travail, appeler `bilan_fiches` (`python3 valider-fiche.py --bilan --date <D>`, `PROMPT-agent-abonnes.md`, §7.5 et §10) et garder le récapitulatif dans son propre journal.
