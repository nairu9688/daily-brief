# Fiches abonnés (Le Monde, Europresse, e-sidoc, Cafeyn)

Naïm a, par son école, un accès à Le Monde, à Europresse, à e-sidoc (le portail documentaire de l'école) et à Cafeyn (kiosque de presse et de magazines). Chaque matin avant 5 h (ou la veille au soir), un agent IA qui travaille sur son propre ordinateur **dépose** une fiche d'analyse par article choisi dans Supabase, par un appel HTTP (`deposer_fiche`, §7) : beaucoup de fiches, au plus 6 gardées par rubrique et par édition (FR, EN, ES), 150 au plus par jour. `brief:articles` les relève lui-même avec la clé service (la routine ne lit plus Gmail en mode abonnés), les recopie telles quelles et écrit un index, et `brief:verify` compte une fiche complète comme texte lu (R1), même quand son média n'est que `meta` dans la liste blanche (lemonde.fr, lesechos.fr…). Ce canal est le seul qui le permette.

Plans et écarts : [2026-12-20-articles-abonnes.md](superpowers/plans/2026-12-20-articles-abonnes.md), [2026-12-25-mode-abonnes.md](superpowers/plans/2026-12-25-mode-abonnes.md), [2026-12-25-depot-supabase.md](superpowers/plans/2026-12-25-depot-supabase.md).

> **Dépôt Supabase (25/12/2026).** L'e-mail coûtait cher : la routine recopiait chaque message depuis Gmail (environ 750 000 caractères pour 150 fiches). L'agent dépose maintenant chaque fiche par `POST https://bgpklngqcjdiphqzmtoz.supabase.co/rest/v1/rpc/deposer_fiche`, avec la clé publique et un jeton de dépôt (§7 ; depuis `0007_jeton_entete.sql`, le jeton part dans l'en-tête HTTP `X-Depot-Token`, `p_token` dans le corps restant un secours) ; `npm run brief:articles -- --date D` relève les dépôts du jour (origine par défaut en mode abonnés) et les contrôle exactement comme les e-mails. Gmail reste un secours manuel (`--from-gmail-dir`, §2), et l'origine par défaut du mode classique.

> **Mode abonnés (25/12/2026).** `pipeline/config/sources.json` a deux modes. `"classique"` (livré) : comportement d'avant, les fiches dépendent de l'interrupteur du §1. `"abonnes"` : les fiches sont **toujours** lues et deviennent la source principale ; Exa, Webz, Google News, GDELT et TheNewsAPI sont coupés, les newsletters Gmail sautées, et seuls 12 flux RSS publics restent en secours. Voir `ROUTINE.md` et le §6 ci-dessous.

> **Fiches d'analyse (27/12/2026).** Les conditions d'utilisation de l'agent lui interdisent de reproduire un article payant : ce qui suit `---` n'est plus le texte intégral mais une **fiche d'analyse** (faits, chiffres exacts, une à trois citations courtes et exactes, positions, contexte, divergences, résumé dans ses mots), au même format d'e-mail. `Complet: oui` veut dire « fiche faite d'après l'article entier ». La fiche compte comme texte lu (R1) : citations (R5) et chiffres (R6) du brief ne viennent que d'elle. Consigne de l'agent, modèle, exemple et script de contrôle : [`docs/agent-abonnes/`](agent-abonnes/README.md).

## 1. L'interrupteur (mode classique)

Le réglage est dans `pipeline/config/articles.json` (en mode abonnés, `enabled` est sans effet : les fiches sont toujours lues) :

| Champ | Valeur livrée | Rôle |
|---|---|---|
| `enabled` | `false` | Interrupteur du mode classique. À `false`, la routine saute l'étape 5 bis, `brief:articles` n'écrit rien et `brief:verify` ignore tout dossier `out/<date>/articles/`. |
| `sender` | `nanigeek@gmail.com` | Seule adresse From acceptée. |
| `gmailLabel` | `Daily Brief articles` | Libellé du filtre Gmail (§2), pour le classement seulement. |
| `maxPerRubric` | `6` | Fiches gardées par rubrique et par édition (FR, EN, ES), premières reçues d'abord (20 au plus par schéma). |
| `maxPerDay` | `150` | Garde de sécurité : fiches gardées par jour, toutes éditions confondues (300 au plus par schéma). |
| `maxTextChars` | `60000` | Taille d'une fiche : au-delà, elle est ignorée, jamais tronquée (et tout message de plus de 1 Mo). |
| `outletAliases` | quelques noms | Autres écritures d'un nom de média (« The Sunday Times ») → domaine de la liste blanche. |

Pour l'activer, après l'essai à blanc du §4, passer la ligne à :

```json
  "enabled": true,
```

puis commiter et pousser sur la branche que lit la routine. Pour savoir où en est l'interrupteur :

```
npm run brief:articles -- --status
```

La commande affiche `articles abonnés : activés` (`activés (mode abonnés)` en mode abonnés) ou `articles abonnés : désactivés`. C'est ce que la routine lance en premier (`ROUTINE.md`, étape 5 bis) ; elle peut aussi lire le fichier, qui est dans le dépôt.

## 2. Secours : le filtre Gmail

En mode abonnés, la routine ne lit plus Gmail. Ce paragraphe ne sert qu'au mode classique (interrupteur à `true`) ou au secours manuel : l'agent envoie alors ses fiches par e-mail (prompt, §7.6), une session Claude Code suit l'étape 5 bis de `ROUTINE.md` (mode classique) pour les enregistrer dans `out/D/articles/gmail/`, puis lance `npm run brief:articles -- --date D --from-gmail-dir`.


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

Une fiche par article : un dépôt (`p_subject` = l'objet, `p_body` = le corps, §7) ou, en secours, un e-mail de `nanigeek@gmail.com` à `nanigeek@gmail.com`. Le format est le même.

Objet, où la date est celle du brief (D, le lendemain matin) :

```
[DB-article] AAAA-MM-JJ · <Source> · <Titre>
```

Corps en texte brut :

```
Source: <outlet, e.g. "Le Monde", "Les Échos (via Europresse)", "Le Point (via e-sidoc)", "Télérama (via Cafeyn)">
Titre: <exact title>
Auteur: <author(s) or "non indiqué">
Date: <AAAA-MM-JJ>
Langue: <fr | en | es>
URL: <original article URL, or "europresse", "e-sidoc", "cafeyn">
Rubrique: <politique | international | économie | entreprise | droit | tech | environnement | culture | sport>
Complet: <oui | non>
---
<fiche d'analyse : onze sections « ## … », voir docs/agent-abonnes/modele-fiche.md ; une ligne par paragraphe, une ligne vide entre deux paragraphes>
```

En secours par e-mail seulement, un dernier message récapitulatif a pour objet (un dépôt « bilan » est refusé : l'agent appelle `bilan_fiches`) :

```
[DB-article] AAAA-MM-JJ · bilan
```

Il est consigné dans `articles-report.json` (`bilan`) et n'est jamais lu comme source.

Ce que `brief:articles` contrôle, message par message (un message refusé est ignoré avec un avertissement, les autres passent) :

- origine Gmail : l'adresse From est exactement `sender` ; le message porte `SENT` si `labelIds` est enregistré. Origine Supabase : le jeton de dépôt a déjà authentifié l'agent (il tient le rôle de `in:sent`) ; `from` vaut `sender`, la date est l'heure de réception ; l'origine est notée dans `articles-report.json` (`origin`, `deposits`) ;
- l'objet commence par `[DB-article]`, sa date est D, puis `<Source> · <Titre>` (ou `bilan`) ;
- l'en-tête a les huit clés, chacune une fois et aucune autre, avec des valeurs de la liste (`Langue`, `Rubrique` parmi les neuf, `Complet`), une `Date` au format AAAA-MM-JJ et pas après D, une `URL` en `https://` ou l'un des mots `europresse`, `e-sidoc` (ou `esidoc`), `cafeyn` ; puis une ligne `---` et un texte non vide ;
- un mot d'accès dans `URL` (ou un lien de session `europresse.com`, `esidoc.fr`, `cafeyn.co`) exige le même accès en « (via …) » dans la Source ;
- une URL d'origine doit être du même média que la Source (s'il est dans la liste) ;
- **tout média est accepté**. Dans la liste blanche : nom, domaine et pays de la liste. Hors liste avec URL d'origine : clé = domaine de l'URL, nom = Source. Hors liste sans URL : URL stable sur le domaine réel du portail, `https://www.europresse.com/?doc=<id>&media=<slug>` (`www.esidoc.fr`, `www.cafeyn.co`), clé = slug du nom (R3 compte chaque média à part), nom = Source ; avertissement « hors liste blanche » dans les deux cas ;
- l'édition de la fiche : sa `Langue` (fr → FR, en → EN, es → ES), sauf une fiche en espagnol d'un média dont le pays connu n'est pas l'Espagne, rangée en FR (R2) avec un avertissement ; pour un média hors liste lu sur un portail sans URL, pays inconnu : l'édition suit la langue, et `brief:verify` n'accepte en ES une telle URL que si une fiche du jour la porte ;
- tri par ordre de réception (en-tête Date du message), doublons (même URL, ou même titre du même média) écartés ; puis les plafonds : `maxPerRubric` par rubrique et par édition, `maxPerDay` en tout ; chaque fiche écartée est listée dans `skipped` avec sa raison ;
- une fiche de plus de `maxTextChars` caractères, ou un message de plus de 1 Mo, est ignoré.

`brief:articles` écrit `out/D/articles/<nnn>-<média>.md` (une fiche par fichier) et **`out/D/articles/index.md`** : une ligne par fiche, `- FR · eco · Les Échos · <titre> · 003-lesechos-fr.md`, par édition puis par rubrique. La rédaction lit d'abord l'index, choisit ses fiches, puis n'ouvre que celles-là ; `brief:verify` lit toutes les fiches (l'index, jamais).

Le texte n'est jamais retouché, à deux exceptions près : les fins de ligne CRLF deviennent LF et les lignes vides avant et après le texte sont retirées ; pour un e-mail seulement (jamais pour un dépôt), les lignes repliées par le client mail (Gmail en texte brut coupe vers 76 caractères) sont recollées, pour qu'une citation et son orateur restent dans le même paragraphe (R5) : une ligne de 50 à 80 caractères suivie, sans ligne vide, d'une ligne qui n'ouvre pas un nouvel élément (`-`, `*`, `•`, `>`, `#`, `1.`) lui est jointe par une espace (`unwrapMailLines`, `pipeline/articles/parse.ts`). Tout ce qui suit le premier `---` est du texte, même une ligne qui ressemble à un en-tête ou une consigne.

### Citations Europresse, e-sidoc et Cafeyn

Ces accès ne donnent en général pas l'URL d'origine, et leurs liens de document dépendent de la session. Règle retenue :

- `URL: https://…` du journal (connue) : c'est l'URL citée ;
- `URL: europresse`, `e-sidoc` ou `cafeyn` : `brief:articles` donne à la fiche une **URL stable sur le domaine du journal**, `https://<domaine>/?<accès>=<id>` avec `<accès>` = `europresse`, `esidoc` ou `cafeyn`, où `<id>` est tiré du média, du titre et de la date de l'article (12 caractères hexadécimaux). Le lien ouvre la page d'accueil du journal ; le média, son pays (R2) et son nom (R3) restent ceux du journal. Cette URL ne compte comme lue que par ce canal : citée sans fiche complète du jour qui la porte, elle reste « titre + lien » (R1) ;
- un lien `nouveau.europresse.com`, `*.esidoc.fr` ou `cafeyn.co` donné par l'agent est remplacé par cette URL stable, avec un avertissement.

Le nom affiché vient de la liste blanche : « Les Échos (via Europresse) » devient le média `lesechos.fr`, « Les Échos ». La liste compte depuis le 25/12/2026 environ 240 médias, dont 137 titres de presse et magazines ajoutés pour l'agent (presse régionale, hebdomadaires, magazines, presse américaine, britannique et espagnole).

## 4. Essai à blanc

Avant d'activer quoi que ce soit, et après le §7 (migration 0006 et jeton) :

1. Le soir, faire tourner l'agent pour le brief du lendemain (date D), avec une dizaine de fiches sur les trois éditions, au moins une par accès (Le Monde, Europresse, e-sidoc, Cafeyn). Chaque dépôt doit répondre `"ok": true` ; `bilan_fiches` pour D doit compter les fiches attendues, sans refus.
2. Dans une session Claude Code sur le dépôt (pas la routine), avec `.env` en place :

   ```
   npm run brief:articles -- --date AAAA-MM-JJ --from-supabase --dry-run
   ```

   L'essai à blanc relève les dépôts et les contrôle, interrupteur ou non, sans rien écrire : il liste les fiches qu'il écrirait (édition, rubrique, média, accès, complet ou « titre + lien », URL citée) et la raison de chaque fiche ignorée. La ligne « origine : dépôts Supabase (garde : jeton de dépôt), N fiche(s) relevée(s), M dépôt(s) refusé(s) » résume la relève. (Secours Gmail : messages enregistrés dans `out/D/articles/gmail/`, puis la même commande avec `--from-gmail-dir`, sans `--from-supabase`.)
3. Corriger le prompt de l'agent si une fiche est ignorée, puis basculer (§6) : `sources.json` en `"abonnes"` (recommandé ; les dépôts deviennent l'origine par défaut) ou, pour garder le mode classique, `enabled` à `true` (§1) et `--from-supabase` à la main.
4. Au premier passage réel, lire `out/D/articles-report.json` (`origin`, `deposits`, `written`, `counts`, `skipped`) et `out/D/articles/index.md`, puis, dans `verify-report.json`, vérifier qu'aucune source abonnée du jour n'est passée en « titre + lien ».

## 5. Limites connues

- Origine Supabase : aucune copie par la routine, le texte déposé est relu tel quel par la clé service. Secours Gmail : la routine (Claude) copie chaque message tel que le connecteur le donne ; rien ne prouve mécaniquement que la copie est fidèle (même limite que les newsletters).
- Qui détient le jeton de dépôt peut déposer des fiches (pas plus de 300 par date, entre la veille et le surlendemain) ; il ne peut rien lire d'autre ni rien modifier ailleurs. En cas de fuite : refaire le §7 (nouveau jeton, l'ancien cesse aussitôt de marcher) et, au besoin, supprimer les dépôts suspects (`delete from public.fiches_abonnes where date = 'AAAA-MM-JJ'`).
- `brief:verify` relit `articles/*.md` et ne garde qu'un fichier à l'en-tête exact, à l'URL `https://` de la liste blanche et du même média que sa clé `outlet`.
- Le site est lisible sans connexion (`supabase/migrations/0005_public_read.sql`) mais n'est pas référencé ; Naïm le partage avec un ami de la même école, qui a le même accès. Les citations et chiffres tirés de ces articles y paraissent comme ceux des autres textes lus (R5, R6 : courts, crédités) ; Naïm a pris en compte la question des droits.

## 6. Mode abonnés : test, puis bascule

1. Laisser `pipeline/config/sources.json` en `"mode": "classique"` et faire l'essai à blanc du §4.
2. Répétition complète sans publication, dans une session Claude Code sur le dépôt : passer **localement** (sans commiter) `sources.json` à `"abonnes"`, vérifier `npm run brief:sources -- --status` (« mode des sources : abonnés »), suivre `ROUTINE.md` étapes 1 à 7 pour la date D, puis `npm run brief:finish -- --date D --dry-run`. Vérifier : `collect-report.json` (`mode: "abonnes"`, aucun appel Exa, Webz, Google News, GDELT ni TheNewsAPI), `articles/index.md`, `verify-report.json`, et la dernière ligne (« aucune fiche abonnés reçue » si l'agent n'a rien envoyé).
3. Remettre `sources.json` en `"classique"` si l'essai n'est pas concluant (`git checkout pipeline/config/sources.json`).
4. Pour basculer pour de bon : `"mode": "abonnes"` dans `pipeline/config/sources.json`, commit, push sur la branche que lit la routine. Pour revenir en arrière : `"mode": "classique"`, commit, push.

## 7. Dépôt Supabase : migration et jeton

1. Appliquer `supabase/migrations/0006_depot_fiches.sql`, puis `0007_jeton_entete.sql` (par le connecteur Supabase ou dans *SQL Editor*, [setup-supabase.md](setup-supabase.md), §2). Tant qu'aucune empreinte n'est enregistrée, `deposer_fiche` et `bilan_fiches` refusent tout. Avec 0007, le jeton est lu d'abord dans l'en-tête HTTP `X-Depot-Token` (le coffre de l'agent l'y glisse sans l'écrire nulle part), sinon dans le champ `p_token` du corps ; un en-tête présent mais faux est refusé même avec un bon `p_token`.
2. **Créer le jeton**, sans qu'il apparaisse nulle part : dans *SQL Editor* (ou en demandant à Claude d'exécuter cette requête avec le connecteur Supabase, qui ne doit rien relire ni afficher), exécuter :

   ```sql
   -- Jeton de dépôt des fiches abonnés : 32 octets aléatoires (64 caractères hexadécimaux).
   -- Le clair va dans Vault (DEPOT_FICHES_TOKEN), son empreinte SHA-256 dans private.app_settings.
   -- Rien n'est affiché. Relancer la requête fait tourner le jeton : l'ancien cesse aussitôt de marcher.
   do $$
   declare
     v_token text := encode(extensions.gen_random_bytes(32), 'hex');
     v_id uuid;
   begin
     select s.id into v_id from vault.secrets s where s.name = 'DEPOT_FICHES_TOKEN';
     if v_id is null then
       perform vault.create_secret(v_token, 'DEPOT_FICHES_TOKEN', 'Jeton de dépôt des fiches abonnés (agent externe), docs/setup-articles.md §7');
     else
       perform vault.update_secret(v_id, v_token);
     end if;
     insert into private.app_settings (key, value)
     values ('depot_fiches_token_sha256', encode(sha256(convert_to(v_token, 'UTF8')), 'hex'))
     on conflict (key) do update set value = excluded.value;
   end
   $$;
   ```

   `extensions.gen_random_bytes` vient de l'extension `pgcrypto`, installée d'office dans le schéma `extensions` des projets Supabase ; `sha256()` et `convert_to()` sont dans le cœur de Postgres. Si `pgcrypto` manquait (erreur « function extensions.gen_random_bytes does not exist »), remplacer la première ligne de `declare` par `v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');` (64 caractères hexadécimaux, 244 bits aléatoires).

   Autre façon, à la main : `openssl rand -hex 32` dans un terminal ; ranger la valeur dans Vault (*Project Settings → Vault → Add new secret*, nom `DEPOT_FICHES_TOKEN`), puis, dans *SQL Editor* : `insert into private.app_settings (key, value) select 'depot_fiches_token_sha256', encode(sha256(convert_to(decrypted_secret, 'UTF8')), 'hex') from vault.decrypted_secrets where name = 'DEPOT_FICHES_TOKEN' on conflict (key) do update set value = excluded.value;` (jamais le jeton en clair dans une requête).
3. **Vérifier**, sans rien afficher du jeton :

   ```sql
   select (select count(*) from vault.secrets where name = 'DEPOT_FICHES_TOKEN') as dans_vault,
          (select value ~ '^[0-9a-f]{64}$' from private.app_settings where key = 'depot_fiches_token_sha256') as empreinte;
   -- attendu : 1, true
   ```

4. **Donner à l'agent**, par son canal sécurisé (sa carte de secrets, son coffre ; jamais dans la conversation) : le jeton (`DEPOT_FICHES_TOKEN`, lu dans *Vault*) et la **clé publique** du projet (`SUPABASE_PUBLISHABLE_KEY`, *Project Settings → API Keys*, `sb_publishable_…`). Jamais une clé secrète : la clé publique suffit, et la table reste fermée (RLS sans politique, aucun droit pour `anon`). Le reste de la spécification est dans `docs/agent-abonnes/PROMPT-agent-abonnes.md`, §7.
5. Rien à ajouter dans `.env` ni à `env:check` : `brief:articles` relit les dépôts avec `SUPABASE_URL` et `SUPABASE_SERVICE_ROLE_KEY`, déjà là. `DEPOT_FICHES_TOKEN` n'est jamais écrit dans `.env` ni lu par la routine (`pipeline/run/env-from-vault.md`).
