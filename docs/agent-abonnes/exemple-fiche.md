# Exemple de fiche d'analyse (FICTIF)

> **Tout est inventé dans cet exemple** : l'article, son titre, son URL, la journaliste, les personnes citées, les chiffres et les citations. Il n'existe aucun article du Monde de ce titre. Il sert seulement à montrer la forme exacte d'une fiche que `brief:articles` accepte et que `valider-fiche.py` déclare « OK ».

Situation imaginée : le brief du **dimanche 27 décembre 2026** (date D). L'agent a lu le matin, avant 5 h, une analyse du Monde parue la veille, le 26 décembre.

Au dépôt (`deposer_fiche`, `PROMPT-agent-abonnes.md`, §7) : `p_date` = la date de l'objet, `p_subject` = la première ligne ci-dessous sans « Objet: », `p_body` = tout le reste, à partir de `Source:`. Le bloc ci-dessous est le brouillon complet tel que le script le lit (`python3 valider-fiche.py exemple-fiche.md`, puis `--date 2026-12-27 --deposer` pour le déposer).

```text
Objet: [DB-article] 2026-12-27 · Le Monde · Budget 2027 : la Cour des comptes juge la trajectoire de déficit fragile (exemple fictif)

Source: Le Monde
Titre: Budget 2027 : la Cour des comptes juge la trajectoire de déficit fragile (exemple fictif)
Auteur: Camille Arnaud (journaliste fictive)
Date: 2026-12-26
Langue: fr
URL: https://www.lemonde.fr/economie/article/2026/12/26/exemple-fictif-budget-2027-cour-des-comptes_0000000_3234.html
Rubrique: économie
Complet: oui
---
## Lecture

Type de papier : analyse (faits, puis interprétation de la journaliste).

Lu : article entier, sur lemonde.fr, dans la session déjà ouverte.

Longueur : environ 1450 mots.

## Résumé

Dans un avis publié le 24 décembre, la Cour des comptes estime que la trajectoire de déficit public prévue par le gouvernement pour 2027 est fragile. Le gouvernement vise un déficit de 5,4 % du PIB en 2027, après 5,9 % attendus en 2026. Pour y parvenir, il compte sur 40 milliards d'euros d'économies et sur une croissance de 1,2 %, une hypothèse que la Cour juge optimiste. La ministre des comptes publics défend un choix de crédibilité vis-à-vis des partenaires européens ; l'opposition de gauche dénonce des coupes dans les services publics, la droite réclame davantage de baisses de dépenses. La journaliste souligne que l'écart entre l'hypothèse du gouvernement et celle de la Banque de France, à 0,9 %, pèse sur la crédibilité de l'ensemble. Le texte doit revenir à l'Assemblée nationale en janvier.

## Faits clés

- La Cour des comptes a rendu le 24 décembre un avis sur la trajectoire des finances publiques.
- Le gouvernement vise un déficit de 5,4 % du PIB en 2027.
- L'effort annoncé est de 40 milliards d'euros d'économies.
- L'hypothèse de croissance retenue est de 1,2 %, contre 0,9 % pour la Banque de France.
- Le projet de loi revient à l'Assemblée nationale en janvier.

## Chiffres clés

- 5,4 % du PIB · déficit public visé par le gouvernement · année 2027 · gouvernement, projet de loi de finances, cité par l'article
- 5,9 % du PIB · déficit public attendu · année 2026 · gouvernement, cité par l'article
- 40 milliards d'euros · économies prévues dans le budget · année 2027 · gouvernement, cité par l'article
- 1,2 % · hypothèse de croissance du PIB retenue par le gouvernement · année 2027 · gouvernement, cité par l'article
- 0,9 % · prévision de croissance du PIB de la Banque de France · année 2027, prévision publiée en décembre 2026 · Banque de France, citée par l'article

## Citations

« Nous avons fait le choix de la crédibilité plutôt que de la facilité », a déclaré la ministre des comptes publics, Hélène Vasseur (personnage fictif).

« La trajectoire reste fragile et repose sur des hypothèses de croissance optimistes », écrit le premier président de la Cour des comptes, Marc Delorme (personnage fictif), dans l'avis cité par l'article.

## Acteurs et positions

- Gouvernement (Hélène Vasseur, ministre des comptes publics) : défend la trajectoire, présentée comme un gage de crédibilité auprès de la Commission européenne.
- Cour des comptes (Marc Delorme, premier président) : juge la trajectoire fragile et l'hypothèse de croissance optimiste ; ne remet pas en cause l'objectif lui-même.
- Opposition de gauche : dénonce des économies faites sur les services publics (position résumée par la journaliste, sans citation).
- Droite : réclame davantage d'économies sur les dépenses de fonctionnement (position résumée par la journaliste).

## Contexte

La France est visée par une procédure européenne pour déficit excessif. Chaque automne, le projet de loi de finances fixe la trajectoire du déficit ; la Cour des comptes et le Haut Conseil des finances publiques en évaluent la sincérité. L'article rappelle que les hypothèses de croissance du gouvernement ont été plusieurs fois jugées optimistes ces dernières années.

## Nouveau par rapport à la veille

L'avis de la Cour des comptes est nouveau : il n'était pas connu avant le 24 décembre. Le reste (objectif de déficit, montant des économies) était déjà public.

## Divergences et points contestés

- Hypothèse de croissance : 1,2 % pour le gouvernement, 0,9 % pour la Banque de France ; même mesure (croissance du PIB en 2027), même périmètre.
- Les Échos (via Europresse), lu ce matin, chiffre l'effort à 38 milliards d'euros : à vérifier, le périmètre n'est peut-être pas le même (l'article des Échos inclut-il la Sécurité sociale ?).

## Angle prépa ECT

Éco-droit : politique budgétaire, solde public, règles budgétaires européennes, rôle de la Cour des comptes (institution de contrôle).

## Limites de la fiche

L'article ne détaille pas la répartition des 40 milliards d'euros entre État, Sécurité sociale et collectivités. La position de l'opposition est résumée par la journaliste, sans citation directe. L'écart avec le chiffre des Échos n'est pas tranché.
```

Cette fiche est en français (`Langue: fr`) : ses citations sont suivies de « a déclaré » ou « écrit ». Pour un article anglais ou espagnol, toute la fiche est dans la langue de l'article, verbe d'attribution compris (`PROMPT-agent-abonnes.md`, §6.2 et §8) :

- `Langue: en` : “We will not back down on this,” said Keir Starmer, Prime Minister.
- `Langue: es` : « No vamos a ceder ante el chantaje », dijo Pedro Sánchez, presidente del Gobierno.

La réponse de `deposer_fiche` à ce dépôt :

```json
{ "ok": true, "id": "3f0c2a8e-…", "status": "accepted", "duplicate": false, "errors": [] }
```

En fin de travail, `bilan_fiches` pour le 2026-12-27 répondrait :

```json
{ "ok": true, "date": "2026-12-27", "total": 1, "accepted": 1, "rejected": 0, "plafond": 300,
  "par_langue": { "fr": { "économie": 1 } }, "refus": [] }
```
