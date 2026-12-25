# Modèle vierge d'un e-mail « fiche d'analyse »

Un e-mail par article. Copier le bloc ci-dessous, remplacer **chaque** `<…>` (chevrons compris), puis contrôler le brouillon avec `python3 valider-fiche.py brouillon.txt` avant l'envoi.

- **Objet** de l'e-mail : la première ligne, sans le mot « Objet: ».
- **Corps** de l'e-mail : tout le reste, à partir de `Source:`, en texte simple (pas de mise en forme, pas de pièce jointe).
- Pas de ligne vide ni d'espace avant les clés de l'en-tête ; les huit clés, chacune une fois, puis une ligne `---` seule.
- Une ligne par paragraphe ou par élément de liste, et une ligne vide entre deux paragraphes. Ne coupez jamais vous-même une phrase sur deux lignes.
- Ne laissez aucune section vide : écrivez « Aucun. », « Aucune citation exacte retenue. » ou « Rien de nouveau. ».

Valeurs permises :

| Clé | Valeur |
|---|---|
| `Source` | Nom du média tel que dans la liste du prompt (« Le Monde », « The New York Times »…) ; lu sur Europresse : « <Média> (via Europresse) » ; lu sur Eureka (portail de l'école) : le nom du média seul, avec l'URL d'origine du journal (sinon, ne pas envoyer) |
| `Titre` | Titre exact de l'article |
| `Auteur` | Auteur(s), ou `non indiqué` |
| `Date` | Date de parution, `AAAA-MM-JJ`, jamais après la date de l'objet |
| `Langue` | `fr`, `en` ou `es` (langue de l'article) |
| `URL` | URL `https://` de l'article sur le site du journal, ou le mot `europresse` |
| `Rubrique` | `politique`, `international`, `économie`, `droit`, `tech`, `environnement`, `culture` ou `sport` (entreprises et management : `économie`) |
| `Complet` | `oui` si la fiche est faite d'après l'article entier ; `non` si seuls le titre et le chapô étaient accessibles |

```text
Objet: [DB-article] <AAAA-MM-JJ du brief> · <Source> · <Titre exact>

Source: <Source>
Titre: <Titre exact>
Auteur: <Auteur(s) ou non indiqué>
Date: <AAAA-MM-JJ de parution>
Langue: <fr | en | es>
URL: <https://… ou europresse>
Rubrique: <politique | international | économie | droit | tech | environnement | culture | sport>
Complet: <oui | non>
---
## Lecture

Type de papier : <analyse | enquête | décryptage | entretien | reportage | tribune | éditorial | portrait>.

Lu : <article entier | titre et chapô seulement>, sur <lemonde.fr | Europresse | Eureka>.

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

« <citation exacte, 30 mots au plus, recopiée de l'article> », a déclaré <Prénom Nom>, <fonction>.

« <deuxième citation exacte, facultative> », selon <Prénom Nom>, <fonction>.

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

Le dernier e-mail du matin, le bilan :

```text
Objet: [DB-article] <AAAA-MM-JJ du brief> · bilan

Bilan du <AAAA-MM-JJ>
Fiches envoyées : <N> (Le Monde : <n> ; Europresse : <n> ; Eureka : <n>)
Articles ouverts mais non retenus : <n> (<raison courte>)
Incidents : <aucun | reconnexion demandée | captcha | site indisponible…>
Fin du travail : <HH:MM> (heure de Paris)
```
