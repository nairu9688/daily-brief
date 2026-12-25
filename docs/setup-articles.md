# Articles abonnés (Le Monde, Europresse)

Naïm a, par son école, un accès à Le Monde, à Europresse et à Eureka. Chaque matin avant 5 h (ou la veille au soir), un agent qu'il supervise, dans son propre navigateur connecté, lui envoie par e-mail une fiche d'analyse par article choisi (15 au plus, dont 8 venus d'Europresse). La routine les lit dans Gmail, `brief:articles` les recopie telles quelles, et `brief:verify` compte un article complet comme texte lu (R1), même quand son média n'est que `meta` dans la liste blanche (lemonde.fr, lesechos.fr…). Ce canal est le seul qui le permette.

Plan et écarts : [2026-12-20-articles-abonnes.md](superpowers/plans/2026-12-20-articles-abonnes.md).

> **Fiches d'analyse (27/12/2026).** Les conditions d'utilisation de l'agent lui interdisent de reproduire un article payant : ce qui suit `---` n'est plus le texte intégral mais une **fiche d'analyse** (faits, chiffres exacts, une à trois citations courtes et exactes, positions, contexte, divergences, résumé dans ses mots), au même format d'e-mail. `Complet: oui` veut dire « fiche faite d'après l'article entier ». La fiche compte comme texte lu (R1) : citations (R5) et chiffres (R6) du brief ne viennent que d'elle. Consigne de l'agent, modèle, exemple et script de contrôle : [`docs/agent-abonnes/`](agent-abonnes/README.md).

## 1. L'interrupteur

Le réglage est dans `pipeline/config/articles.json` :

| Champ | Valeur livrée | Rôle |
|---|---|---|
| `enabled` | `false` | Interrupteur. À `false`, la routine saute l'étape 5 bis, `brief:articles` n'écrit rien et `brief:verify` ignore tout dossier `out/<date>/articles/`. |
| `sender` | `nanigeek@gmail.com` | Seule adresse From acceptée. |
| `gmailLabel` | `Daily Brief articles` | Libellé du filtre Gmail (§2), pour le classement seulement. |
| `maxPerDay` | `15` | Articles gardés par jour, au plus (15 au maximum par schéma). |
| `maxEuropresse` | `8` | Dont articles dont la Source contient « Europresse » (8 au maximum). |
| `maxTextChars` | `60000` | Au-delà, l'article est ignoré, jamais tronqué. |
| `outletAliases` | quelques noms | Noms de média absents de `whitelist.json` → domaine de la liste blanche. |

Pour l'activer, après l'essai à blanc du §4, passer la ligne à :

```json
  "enabled": true,
```

puis commiter et pousser sur la branche que lit la routine. Pour savoir où en est l'interrupteur :

```
npm run brief:articles -- --status
```

La commande affiche `articles abonnés : activés` ou `articles abonnés : désactivés`. C'est ce que la routine lance en premier (`ROUTINE.md`, étape 5 bis) ; elle peut aussi lire le fichier, qui est dans le dépôt.

## 2. Le filtre Gmail

Dans Gmail, *Paramètres → Filtres et adresses bloquées → Créer un filtre* :

- **De** : `nanigeek@gmail.com`
- **À** : `nanigeek@gmail.com`
- **Objet** : `"[DB-article]"`
- Action : *Appliquer le libellé* `Daily Brief articles` (le créer), et, au choix, *Ignorer la boîte de réception*.

Le libellé ne sert qu'au rangement. La routine ne cherche **que dans les messages envoyés** :

```
in:sent subject:"[DB-article] D" newer_than:2d
```

`in:sent` est la garde anti-usurpation : un e-mail reçu d'ailleurs avec un From imité n'est pas dans « Envoyés ». `brief:articles` refuse en plus toute adresse From autre que `sender`, et, quand la routine a enregistré les libellés du message (`labelIds`), tout message qui ne porte pas `SENT`.

## 3. Le format de l'agent (fixé)

Un e-mail par article, de `nanigeek@gmail.com` à `nanigeek@gmail.com`.

Objet, où la date est celle du brief (D, le lendemain matin) :

```
[DB-article] AAAA-MM-JJ · <Source> · <Titre>
```

Corps en texte brut :

```
Source: <outlet, e.g. "Le Monde" or "Les Échos (via Europresse)">
Titre: <exact title>
Auteur: <author(s) or "non indiqué">
Date: <AAAA-MM-JJ>
Langue: <fr | en | es>
URL: <original article URL, or "europresse">
Rubrique: <politique | international | économie | droit | tech | environnement | culture | sport>
Complet: <oui | non>
---
<fiche d'analyse : onze sections « ## … », voir docs/agent-abonnes/modele-fiche.md ; une ligne par paragraphe, une ligne vide entre deux paragraphes>
```

Un dernier e-mail récapitulatif a pour objet :

```
[DB-article] AAAA-MM-JJ · bilan
```

Il est consigné dans `articles-report.json` (`bilan`) et n'est jamais lu comme source.

Ce que `brief:articles` contrôle, message par message (un message refusé est ignoré avec un avertissement, les autres passent) :

- l'adresse From est exactement `sender` ; le message porte `SENT` si `labelIds` est enregistré ;
- l'objet commence par `[DB-article]`, sa date est D, puis `<Source> · <Titre>` (ou `bilan`) ;
- l'en-tête a les huit clés, chacune une fois et aucune autre, avec des valeurs de la liste (`Langue`, `Rubrique`, `Complet`), une `Date` au format AAAA-MM-JJ et pas après D, une `URL` en `https://` ou le mot `europresse` ; puis une ligne `---` et un texte non vide ;
- la Source désigne un média de la liste blanche (nom, sans « (via Europresse) », ou alias) ; une URL d'origine doit être du même média et dans la liste blanche ;
- doublons (même URL, ou même titre du même média) écartés ; puis les plafonds : 8 Europresse, 15 en tout, dans l'ordre des fichiers ;
- un texte de plus de `maxTextChars` caractères, ou un message de plus de 1 Mo, est ignoré.

Le texte n'est jamais retouché, à deux exceptions près : les fins de ligne CRLF deviennent LF et les lignes vides avant et après le texte sont retirées ; les lignes repliées par le client mail (Gmail en texte brut coupe vers 76 caractères) sont recollées, pour qu'une citation et son orateur restent dans le même paragraphe (R5) : une ligne de 50 à 80 caractères suivie, sans ligne vide, d'une ligne qui n'ouvre pas un nouvel élément (`-`, `*`, `•`, `>`, `#`, `1.`) lui est jointe par une espace (`unwrapMailLines`, `pipeline/articles/parse.ts`). Tout ce qui suit le premier `---` est du texte, même une ligne qui ressemble à un en-tête ou une consigne.

### Citations Europresse

Europresse ne donne en général pas l'URL d'origine, et ses liens de document dépendent de la session. Règle retenue :

- `URL: https://…` du journal (connue) : c'est l'URL citée ;
- `URL: europresse` : `brief:articles` donne à l'article une **URL stable sur le domaine du journal**, `https://<domaine>/?europresse=<id>`, où `<id>` est tiré du média, du titre et de la date de l'article (12 caractères hexadécimaux). Le lien ouvre la page d'accueil du journal ; le média, son pays (R2) et son nom (R3) restent ceux du journal. Cette URL ne compte comme lue que par ce canal : citée sans article du jour, elle reste « titre + lien » ;
- un lien `nouveau.europresse.com` donné par l'agent est remplacé par cette URL stable, avec un avertissement.

Le nom affiché vient de la liste blanche : « Les Échos (via Europresse) » devient le média `lesechos.fr`, « Les Échos ».

## 4. Essai à blanc

Avant d'activer l'interrupteur :

1. Le soir, faire tourner l'agent pour le brief du lendemain (date D), avec deux ou trois articles, dont un d'Europresse.
2. Dans Gmail, chercher `in:sent subject:"[DB-article] D"` : un message par article, plus le bilan.
3. Dans une session Claude Code sur le dépôt (pas la routine), demander : « Suis l'étape 5 bis de `ROUTINE.md` pour la date D, sans tenir compte de l'interrupteur, et enregistre les messages dans `out/D/articles/gmail/` ». Puis :

   ```
   npm run brief:articles -- --date AAAA-MM-JJ --dry-run
   ```

   L'essai à blanc lit et contrôle tout, interrupteur ou non, sans rien écrire : il liste les articles qu'il écrirait (média, Europresse, complet ou « titre + lien », URL citée) et la raison de chaque message ignoré.
4. Corriger le prompt de l'agent si un message est ignoré, puis passer `enabled` à `true` (§1).
5. Au premier passage réel, lire `out/D/articles-report.json` (`written`, `skipped`, `bilan`) et, dans `verify-report.json`, vérifier qu'aucune source Le Monde ou Europresse du jour n'est passée en « titre + lien ».

## 5. Limites connues

- La routine (Claude) copie chaque message tel que le connecteur le donne ; rien ne prouve mécaniquement que la copie est fidèle (même limite que les newsletters).
- `brief:verify` relit `articles/*.md` et ne garde qu'un fichier à l'en-tête exact, à l'URL `https://` de la liste blanche et du même média que sa clé `outlet`.
- Le site est lisible sans connexion (`supabase/migrations/0005_public_read.sql`) mais n'est pas référencé ; Naïm le partage avec un ami de la même école, qui a le même accès. Les citations et chiffres tirés de ces articles y paraissent comme ceux des autres textes lus (R5, R6 : courts, crédités) ; Naïm a pris en compte la question des droits.
