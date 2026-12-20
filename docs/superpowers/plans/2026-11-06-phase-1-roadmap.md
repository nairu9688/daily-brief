# Daily Brief — Phase 1 : feuille de route d'implémentation

> **Pour les agents :** ce document découpe la phase 1 en sept lots. Chaque lot a (ou aura) son propre plan détaillé dans `docs/superpowers/plans/`, exécuté avec superpowers:subagent-driven-development ou superpowers:executing-plans. Un lot produit un logiciel testable à lui seul. On n'écrit le plan détaillé d'un lot qu'au moment de l'attaquer, parce que les lots 3 à 7 dépendent des vérifications du §16 de la spec.

**Spec de référence :** `docs/specs/2026-11-06-daily-brief-design.md`
**Référence visuelle (fait foi) :** `design/maquette-v2.html`, `design/Daily-Brief-2026-11-06.pdf`, `design/app.css`, `design/pdf.css`, `design/app.js`
**Prototype à porter (pas à réécrire) :** `reference/mapgen2.mjs` (cartes), `reference/render.mjs` (appli + PDF), `reference/content.mjs` (données sources du prototype)

---

## 1. Choix techniques transverses

| Sujet | Choix | Raison |
|---|---|---|
| Runtime | Node 22 (présent dans le conteneur : v22.23) | Aligné sur la routine cloud |
| Monorepo | npm workspaces (`packages/*`, `pipeline`, `apps/*`) | Pas d'outil en plus ; `npm ci` dans la routine |
| Langage | TypeScript strict, exécuté par `tsx` (pas de build pour le pipeline) | Les paquets internes exportent leur `src/index.ts` ; Next.js les transpile via `transpilePackages` |
| Tests | Vitest à la racine (`npm test`) ; Playwright pour les tests visuels (lots 2 et 6) | Un seul lanceur pour tous les paquets |
| Schéma | Zod 4 comme source unique : types TS par `z.infer`, JSON Schema émis par `z.toJSONSchema` dans `packages/schema/edition.schema.json` | Le JSON Schema sert de contrat à Claude au moment de la rédaction |
| Format des fichiers du jour | `out/AAAA-MM-JJ/{fr,en,es}.json` = une `Edition` chacun ; `fixtures/brief-2026-11-06.json` = enveloppe `Brief { date, issue, editions[3] }` | Le pipeline travaille par édition, la fixture regroupe les trois |
| Sortie du contrôle | `brief:verify` écrit `{lang}.verified.json` (toujours conforme R1–R12) et `verify-report.json` ; code de sortie 0 = propre, 1 = corrections appliquées, 2 = schéma invalide | Concilie §7 (« ne bloque jamais l'édition ») et l'annexe A (« corrige ce qu'il signale, recommence ») : la routine relance jusqu'à 3 fois puis rend les fichiers `.verified.json` |
| Date du jour | Toujours la date de Paris (`Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' })`) | La routine tourne à 05:13 Paris, donc 04:13 UTC |

## 2. Les sept lots

L'ordre conseillé est 1 → 2 → 3 → 4 → 5 → 6 → 7. Le lot 6 (appli web) peut démarrer dès que le lot 4 a posé les migrations Supabase. Le lot 5 (audio) est indépendant des lots 2 à 4.

### Lot 1 — Fondations, schéma et contrôle éditorial ✅ terminé (149 tests)

Plan : `docs/superpowers/plans/2026-11-06-phase-1-lot-1-fondations-schema-verify.md`

- Monorepo, TypeScript, Vitest, `.gitignore` (`out/`, `.env`, `node_modules`).
- `packages/schema` : types et validateurs Zod de `Edition`, `Brief`, `RawCollection` (sortie de la collecte) et `Context` (Threads ouverts), plus l'émission du JSON Schema.
- `pipeline/config/whitelist.json` (statut `full` / `feed` / `meta` et pays de chaque domaine, d'après le §4.2).
- `pipeline/editorial/programme-ect.md` (matières reconnues pour R9, à compléter par Naïm).
- `pipeline/verify/*` : contrôles R1 à R12 et CLI `npm run brief:verify`.
- Tests : validation de schéma sur la fixture, citations (dont le cas de la paraphrase PBS attribuée à J.D. Vance), chiffres, divergences (dont le contre-exemple des rames Eurostar), puis un test de bout en bout du CLI.

**Critère de fin :** `npm test` est vert, et `npm run brief:verify -- --date 2026-11-06 --out <dossier>` s'exécute sur les éditions de la fixture copiées dans un dossier de test.

### Lot 2 — Cartes, photos et PDF ✅ terminé

Plan : `docs/superpowers/plans/2026-11-06-phase-1-lot-2-cartes-photos-pdf.md`

- `packages/maps` : `renderMap(spec: MapSpec, opts?): string` (SVG). C'est le portage de `reference/mapgen2.mjs` généralisé au `MapSpec` : `conic-france`, `conic-europe`, `conic-spain`, `albers-usa` et `world`. Il reprend `clipExtent`, l'arrondi entier des coordonnées, la grille de points, les classes `land` / `focus` / `focus-soft` / `pulse` / `marker` / `bubble` / `arc` / `maplabel`, les cercles proportionnels (`k = 0.072 × √valeur`, comme le prototype) et l'arc interpolé avec sa flèche sinusoïdale. Les codes ISO alpha-3 du `MapSpec` sont convertis vers les identifiants numériques de world-atlas grâce à une table embarquée.
- `packages/maps/qr.ts` : `qrSvg(url)`, le QR code de la source principale.
- `pipeline/render/pexels.ts` : `findPhoto(query)` appelle l'API Pexels (orientation paysage) et remplit `visual.pexels` avec le photographe et l'URL de crédit. Seules les requêtes déjà validées par R11 lui parviennent. **Remplacé le 19/11/2026** par `pipeline/render/commons.ts` (Wikimedia Commons, sans clé, `visual.photo`) : Pexels ne délivre plus de clés d'API. Plan : `docs/superpowers/plans/2026-11-19-photos-wikimedia.md`.
- `packages/render-pdf` : portage de la partie PDF de `reference/render.mjs` (couverture, Morning Brief, sommaire, liens internes vers les trois éditions, encart audio, « Les chiffres du jour », sujets en deux colonnes avec QR code, brèves, tableau de vocabulaire, pied de page avec date, éditions et pagination). Le rendu passe par Playwright `page.pdf({ format: 'A4' })`, avec les polices Geist encodées en base64 depuis le paquet npm `geist`. Le fichier s'appelle `Daily Brief AAAA-MM-JJ.pdf`.
- `pipeline/render/run-render.ts` et le script `brief:render` (sans l'audio, qui arrive au lot 5).
- Tests : chaque projection de la fixture produit un SVG non vide sans coordonnées décimales ; un test visuel compare les couverture FR, sujet fr-1 et vocabulaire ES avec des captures de référence (comparaison pixelmatch, seuil 1 %).
- Point à trancher en début de lot : le prototype PDF utilise `#C08A00` pour l'accent ES, la spec `#C88E00`. Par défaut, on garde `#C08A00` dans le PDF, plus lisible à l'impression, parce que la maquette fait foi.

### Lot 3 — Collecte ✅ terminé

Plan : `docs/superpowers/plans/2026-11-06-phase-1-lot-3-collecte.md`

- Vérification §16 : le plan gratuit de TheNewsAPI renvoie-t-il bien du temps réel sur `/v1/news/top` ? Sinon, Exa devient la découverte principale.
- `pipeline/collect/thenewsapi.ts` : requêtes `/v1/news/top` par langue et rubrique, puis `/v1/news/similar/{uuid}` pour regrouper. Un compteur de budget plafonne à 90 requêtes par jour.
- `pipeline/collect/exa.ts` : `category: news` et `startPublishedDate` ; `contents` est demandé uniquement pour les domaines `full` (R1).
- `pipeline/collect/webz.ts` sert de secours si TheNewsAPI échoue ou passe sous le seuil. `pipeline/collect/rss.ts` lit `pipeline/config/feeds.json`, qui ne contient que des domaines `full` ou `feed`.
- `pipeline/collect/fulltext.ts` : extraction du texte (Readability + linkedom), appelée **uniquement** si `lookupDomain(url).status === 'full'`. C'est la garde R1, testée unitairement.
- `pipeline/collect/dedupe.ts` : normalisation d'URL (déjà écrite au lot 1 dans `pipeline/lib/url.ts`), puis similarité des titres (Jaccard sur trigrammes ≥ 0,6) pour attribuer un `groupId`.
- `npm run brief:collect` écrit `out/<date>/raw.json`, au format `RawCollection` du lot 1.
- `npm run brief:context` lit Supabase (Threads ouverts et sujets de la veille) et écrit `out/<date>/context.json` au format `Context` du lot 1. Il ferme aussi les Threads sans événement depuis 21 jours (R12). Il dépend du lot 4 pour la base ; en attendant, il écrit un contexte vide.
- Tests : dédoublonnage, garde R1, budget de requêtes, parsing de réponses API enregistrées dans `fixtures/api/`.

### Lot 4 — Supabase, publication et Drive ✅ plan détaillé

Plan : `docs/superpowers/plans/2026-11-06-phase-1-lot-4-supabase-publication-drive.md`

- Création du projet Supabase « daily-brief » (région Paris, `eu-west-3`) via le connecteur, après confirmation de Naïm.
- `supabase/migrations/0001_init.sql` : tables du §6.2, contrainte unique `(date, lang)`, buckets privés `audio` et `pdf`, et RLS. La lecture est réservée à l'email de `private.app_settings` (`allowed_email`), testé par `private.is_allowed_user()` (email vide ou session anonyme refusés) ; l'écriture est réservée à la clé service, sauf `vocab_items.selected`, `vocab_items.anki_status` et `threads.followed`, que l'utilisateur autorisé peut modifier.
- La purge à 30 jours des MP3 n'utilise pas pg_cron : `brief:publish` supprime les fichiers par l'API Storage (`audio_expired`, `audio_clear`) et balaie les dossiers orphelins du bucket `audio`.
- `pipeline/publish/supabase.ts` : upsert des éditions, puis suppression et recréation de leurs sujets, sources et vocabulaire. Création ou mise à jour des Threads et `thread_events`. Écriture de `runs`.
- `apps-script/Code.gs` : `doPost` selon le §10 (jeton, dossier `Daily Brief/AAAA/MM - Mois` avec les mois en français, remplacement d'un fichier de même nom en créant le nouveau avant de mettre l'ancien à la corbeille, erreur `drive-quota` en cas de quota Google, réponse `{ ok, ids }`).
- `pipeline/publish/drive.ts` : POST en base64 avec suivi manuel de la redirection 302. En cas d'échec, les fichiers vont dans `drive_pending`. `pipeline/publish/retry-pending.ts` les renvoie au passage suivant.
- `npm run brief:publish`.
- Tests : correspondance `Edition` → lignes SQL (fonction pure), nom du dossier de mois, client Drive contre un serveur HTTP local qui simule le 302 d'Apps Script.

### Lot 5 — Audio ✅ terminé (821 tests)

Plan : `docs/superpowers/plans/2026-11-06-phase-1-lot-5-audio.md`

- Vérification §16 : noms exacts des voix Chirp 3 HD avec `voices.list` filtré sur « Chirp3-HD » (`npm run audio:samples`), et présence de ffmpeg (détectée à chaque passage).
- `pipeline/audio/` (et non `pipeline/render/audio.ts`, une responsabilité par fichier) : découpage de `audioScript` sous 4 500 octets par morceau (limite de l'API : 5 000), aux fins de phrase, sinon aux virgules, sinon entre les mots ; synthèse en MP3 ; concaténation avec ffmpeg en 64 kb/s mono, sinon trame par trame au débit de la source. Le fichier s'appelle `Daily Brief AAAA-MM-JJ FR.mp3`. En cas d'échec, l'édition est publiée sans lecteur.
- `npm run brief:audio`, lancé **avant** `brief:render`, écrit les MP3, `audio.json` (durées, lues pour l'encart du PDF) et `audio-report.json`.
- Script de mise en place `npm run audio:samples` (`pipeline/audio/samples.ts`) : trois échantillons par langue, pour que Naïm choisisse sa voix. Le choix est rangé dans `pipeline/config/voices.json`.
- Tests : découpage (aucun morceau au-dessus de la limite, aucune phrase ni aucun mot coupé), concaténation sur deux vrais MP3 produits par ffmpeg (ignorée sans ffmpeg) et sur des trames synthétiques.

### Lot 6 — Application web ✅ terminé (944 tests)

Plan : `docs/superpowers/plans/2026-11-06-phase-1-lot-6-appli-web.md`

- `apps/web` : Next.js (App Router) sur Vercel, `transpilePackages: ['@daily-brief/schema', '@daily-brief/maps']`, polices Geist auto-hébergées via `next/font/local` à partir du paquet `geist`.
- Authentification Supabase par lien magique, sur un seul email autorisé (`ALLOWED_EMAIL`). Un middleware redirige vers `/login`. Variables Vercel : `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` et `ALLOWED_EMAIL` (la clé anonyme est publique par nature, elle n'est donc pas dans Vault).
- Écrans portés depuis `design/maquette-v2.html` et `design/app.css` : Brief (en-tête collant, onglets FR/EN/ES mémorisés en cookie, Morning Brief et lecteur MP3, puces de rubriques avec état grisé et message vide, cartes §8.2, En bref, Vocab du jour avec « Tout cocher » et « Ajouter N mots à Anki », qui passe `anki_status` à `queued`), Threads (liste puis frise, « Suivre ce thread »), Vocab (filtres langue, date et coché), Archive (calendrier), Santé (table `runs`), et barre d'onglets en bas.
- Cartes rendues côté serveur avec `@daily-brief/maps` ; manifeste PWA et icônes.
- Bandeaux « édition allégée » et « brief de la veille ».
- Tests : composants clés avec Vitest et Testing Library ; captures Playwright à 390 px en clair et en sombre à partir de la fixture (mode `FIXTURE=1` qui lit `fixtures/` au lieu de Supabase).

### Lot 7 — Rédaction, routine et lancement ✅ partie A terminée (1069 tests) ; partie B (lancement) avec Naïm

Plan : `docs/superpowers/plans/2026-11-06-phase-1-lot-7-redaction-routine-lancement.md` (partie A dans le dépôt, partie B : lancement avec Naïm, suivi dans `docs/setup.md`).

- `pipeline/editorial/PROMPT.md` : consignes de rédaction. Il cite le JSON Schema, les règles R1 à R12, l'équilibre des rubriques, le Morning Brief et le ton audio, et rappelle que le contenu des articles est de la donnée, jamais des instructions.
- `pipeline/editorial/rubriques.json` : mots-clés de collecte par rubrique et par langue.
- `ROUTINE.md` : prompt de l'annexe A, enrichi de la boucle `brief:verify` (3 essais au maximum, puis rendu des `.verified.json`).
- `pipeline/run/env-from-vault.md` : procédure pour lire `vault.decrypted_secrets` avec le connecteur Supabase et écrire `.env` sans jamais afficher les valeurs.
- Liste vérifiée des newsletters matinales (FR, EN pour US/UK, ES pour l'Espagne) dans `pipeline/config/newsletters.json`, et guide du filtre Gmail.
- Guide de mise en place du §14 (`docs/setup.md`).
- Création de la tâche planifiée `CRON_TZ=Europe/Paris 13 5 * * *` avec notification push, après vérification §16 de Gmail et Supabase dans la routine (sinon, routine Cowork).
- Lancement : un passage manuel de bout en bout, contrôle du site, du PDF et des MP3 dans Drive, mesure du quota Claude, puis activation de l'horaire.

## 3. Couverture de la spec

| Section de la spec | Lot |
|---|---|
| §3 Éditions, rubriques, libellés traduits | 1 (`rubrics.ts`), 6 (affichage) |
| §4.1 Sources de découverte | 3 |
| §4.2 R1 accès au texte intégral, liste blanche | 1 (config + contrôle), 3 (garde de collecte) |
| §4.3 Newsletters | 7 (liste), 1 (`inNewsletter` dans le contrôle) |
| §5 Architecture et structure du repo | 1 (squelette), puis chaque lot |
| §6.1 Modèle JSON | 1 |
| §6.2 Supabase | 4 |
| §6.3 Secrets via Vault | 7 (procédure), 4 (`.env` lu par le pipeline) |
| §7 R2–R12 | 1 |
| §8.1–8.3 Design et écrans | 6 |
| §8.4 Cartes | 2 |
| §8.5 PDF | 2 |
| §9 Audio | 5 |
| §10 Drive | 4 |
| §11 Routine | 7 |
| §12 Pannes (allégée, sans audio, `drive_pending`, veille, upsert, `runs`) | 3 (seuil de 15 textes), 4, 5, 6 |
| §13 Tests et lancement | 1, 2, 6 (tests), 7 (lancement) |
| §14 Mise en place | 7 |
| §16 Vérifications | 3 (TheNewsAPI), 5 (voix, ffmpeg), 2 (Playwright), 7 (connecteurs) |

## 4. Points relevés pendant la préparation (à trancher par Naïm)

1. **Infobae dans l'édition ES.** La fixture ES cite deux brèves d'Infobae, un média argentin. R2 impose des médias espagnols uniquement. Par défaut, le lot 1 retire ces sources de l'édition ES (`country: "AR"` dans `whitelist.json`). Si Naïm veut garder le bureau espagnol d'Infobae, il suffit de passer son `country` à `ES`.
2. **Sources non vérifiables dans la fixture.** La fixture ne contient pas les textes sources (§6.1). Les tests de R5 et R6 s'appuient donc sur des extraits **reconstitués** dans `fixtures/sources/`, marqués comme tels. Si Naïm a gardé les textes réels de Sud Radio et de PBS du 05/11, il suffit de remplacer ces fichiers ; les tests doivent rester verts.
3. **Accent ES du PDF** : `#C08A00` dans le prototype, `#C88E00` dans la spec (voir lot 2).
4. **Email autorisé** : la spec indique `nanigeek@gmail.com`. Il est paramétrable par `ALLOWED_EMAIL` (lots 4 et 6).

## 5. Consignes issues du lot 1 pour les lots suivants

- **Lot 3 (collecte)** : remplir `text` dans `raw.json` uniquement pour les domaines `full`. Le contrôle l'exige de toute façon et retire sinon citations et chiffres. Émettre `lang` en code ISO 639-1. Utiliser `tryNormalizeUrl`, jamais `normalizeUrl`, sur les URL des API. Tout média espagnol absent de `whitelist.json` sera retiré de l'édition ES : l'y ajouter avec son pays.
- **Lot 7 (routine)** : les fichiers `newsletters/*.md` comptent comme textes lus (R1). Ils doivent donc être écrits **mot pour mot** à partir de Gmail par une étape mécanique, jamais réécrits par la rédaction, sinon le contrôle R1/R5/R6 perd sa valeur. La routine relance `brief:verify` jusqu'à 3 fois ; code 1 : publier les `.verified.json` ; code 2 : ne pas publier l'édition concernée et notifier « Brief incomplet » (le rapport `editions[].written` dit lesquelles sont prêtes).
- **Lot 6 (appli)** : `transpilePackages: ['@daily-brief/schema']`, car le paquet exporte du TypeScript source.

### Consignes issues du lot 3

- **Lot 4 (Supabase)** : implémenter `ContextStore` (`pipeline/context/store.ts`) avec la clé service, sur le modèle de `MemoryContextStore`. Le dernier événement d'un Thread est `max(thread_events.date)`, sinon `updated_at` en date de Paris. Un Thread est fermé quand cette date est antérieure ou égale à `staleCutoff(date)` (`pipeline/context/stale.ts`). Brancher ce store dans `pipeline/context/select-store.ts`, à la place du store vide. `runContext` revalide déjà chaque ligne, borne chaque appel à 30 s et masque `SUPABASE_SERVICE_ROLE_KEY`.
  - **Sans configuration.** Une fois le store Supabase en place, l'absence de `SUPABASE_URL` ou de `SUPABASE_SERVICE_ROLE_KEY` doit donner le code 2 et non un contexte vide ; un drapeau `--allow-empty` reste permis en développement local.
  - **`updated_at`.** Il doit arriver en chaîne ISO avec un `T` et un décalage (supabase-js et PostgREST le font, un client `pg` brut non) : `OpenThreadSchema` refuse sinon le Thread, et `runContext` bloque alors le contexte.
  - **Annulation.** Le store Supabase doit honorer l'`AbortSignal` reçu par chaque méthode, via `.abortSignal(signal)` ; la fermeture est un seul `UPDATE … RETURNING` atomique. Sur un délai dépassé, le rapport dit « résultat de la fermeture inconnu (délai dépassé) » : l'écriture a pu aboutir, et la relance la retrouvera dans `runs` (voir ci-dessous).
  - **Anomalies.** Le store Supabase implémente `anomalies()` : une requête sur les Threads ouverts ayant un `thread_events.date > date + 7`, renvoyée en `{ threadId, kind: 'future-event', detail }`. Ce diagnostic ne bloque jamais le contexte.
  - **Fermetures.** Les consigner dans `runs`, pour qu'une relance ne les perde pas : les Threads fermés ne reviennent plus de `openThreads()`, donc le rapport d'un second passage ne les liste plus.
  - **Dates.** `thread_events.date` est de type `date` (pas `timestamptz`).
- **Lot 6 (appli)** : le bandeau « édition allégée » se fonde sur `perLang.<lang>.light` de `collect-report.json` (moins de 15 textes lus), que la publication recopie dans `runs`.
- **Lot 6 (appli)** : Une ligne `runs` peut rester à `running` si le pipeline meurt avant `save_run` : la page Santé doit afficher « interrompu » pour une ligne `running` de plus de 6 h.
- **Lot 7 (routine)** :
  - **Mise en place.** Lancer `npm run check:thenewsapi` dès que la clé existe. Code 1 : passer `"primary": "exa"` dans `pipeline/config/collect.json` et commiter.
  - **Codes de sortie.** `brief:collect` code 2 : pas de `raw.json`, notifier « Brief incomplet ». `brief:context` code 2 : rédiger sans rattacher ni créer de Thread ce jour-là, et le signaler.
  - **Registre d'usage.** Dans un clone cloud neuf, `out/thenewsapi-usage.json` ne protège que les relances dans le même conteneur ; le persister dans Supabase au lot 4 si nécessaire.
  - **Rubriques.** Affiner `pipeline/editorial/rubriques.json` (catégories, mots-clés et requêtes Exa par langue).
  - **Collecte dégradée.** Quand `collect-report.json` porte `degraded: true` (source coupée, échéance globale, registre d'usage défaillant, découverte principale absente ou vide), la routine continue avec les articles collectés, mais le mentionne dans la notification finale (« collecte dégradée » et les `issues` de niveau `error`).
  - **`SUPABASE_URL`.** Elle n'est pas dans la liste des secrets du Vault de la spec : il faut la fournir explicitement à la routine, avec `SUPABASE_SERVICE_ROLE_KEY`.
  - **Premier passage réel.** Vérifier la redirection apex vers `www` sur les 10 domaines `full` : la lecture du texte intégral utilise l'URL normalisée, sans `www.`. Une redirection refusée (protocole, port ou domaine hors `full`) laisse l'article sans texte.
  - **Groupes de titres.** Au-delà de 25 membres, le regroupement par titre ne rattache plus d'article au groupe : les suivants forment des groupes d'un seul article. Le prompt de rédaction doit savoir qu'un même événement peut alors apparaître sous plusieurs `groupId`.

### Consignes issues du lot 4

- **Lot 5 (audio)** : écrire chaque MP3 dans `out/<date>/` sous le nom `Daily Brief AAAA-MM-JJ FR.mp3` (et `EN`, `ES`), **avant** `brief:publish`. La publication les dépose dans le bucket `audio` au chemin `AAAA-MM-JJ/<langue>.mp3` et remplit `editions.audio_path` ; sans MP3, l'édition est publiée sans lecteur. Un MP3 doit commencer par une étiquette ID3 ou une trame MP3 et peser moins de 15 Mo, sinon il est écarté avec un avertissement. Supprimer d'abord les anciens MP3 du dossier du jour : la publication prend tout MP3 présent pour une édition publiable.
- **Lot 6 (appli)** :
  - **Lecture.** Tout passe par la clé publique et la session de l'utilisateur ; la RLS ne laisse lire que l'adresse de `private.app_settings` (`allowed_email`). `ALLOWED_EMAIL` côté Vercel doit porter la même adresse.
  - **Écriture.** L'utilisateur ne peut modifier que `vocab_items.selected`, `vocab_items.anki_status` et `threads.followed` : un `update` qui nomme une autre colonne est refusé. Le bouton « Ajouter N mots à Anki » passe `anki_status` à `queued`.
  - **Forme des données.** Les rubriques d'une édition et leur ordre sont dans `editions.sections` (`[{ key, title }]`). Les sujets se trient par `stories.position` ; les brèves sont les `sources` dont `story_id` est nul, par `rubric` puis `position`. `morning_brief[].storyId` désigne `stories.key`. Le sous-titre du Thread d'un sujet est `stories.thread_subtitle`.
  - **Fichiers.** `editions.pdf_path` et `editions.audio_path` sont des chemins dans les buckets privés `pdf` et `audio` : créer une URL signée avec la session de l'utilisateur. Un `audio_path` nul signifie « pas de lecteur » (audio en échec, ou MP3 purgé après 30 jours).
  - **Bandeaux.** `editions.status = 'light'` marque l'édition allégée. La page Santé lit `runs` : `status` (`running`, `ok`, `degraded`, `failed`) et `steps.<étape>` (`status`, `finishedAt`, `durationMs`, `counters`, `errors`), plus `steps.closedThreads`. Une ligne restée à `running` signifie que la publication n'a pas eu lieu.
  - **Types.** Générer les types TypeScript de la base depuis le projet réel une fois les migrations appliquées.
- **Lot 7 (routine)** :
  - **Mise en place.** Suivre `docs/setup-supabase.md` (projet, migrations, email autorisé, Vault, Apps Script), puis cocher sa section 7 au premier passage réel.
  - **Variables.** `.env` doit contenir `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `APPS_SCRIPT_URL` et `APPS_SCRIPT_TOKEN`. Sans les deux premières, `brief:context` et `brief:publish` sortent avec le code 2 (`--allow-empty` de `brief:context` est réservé au développement local).
  - **Codes de sortie.** `brief:publish` code 0 : lire `status` dans `publish-report.json` ; `degraded` se signale dans la notification (« Drive en attente », édition manquante). Code 2 : notifier « Brief incomplet : publication impossible ».
  - **Registre d'usage TheNewsAPI.** Il n'est pas persisté dans Supabase par ce lot : il reste dans `out/thenewsapi-usage.json`. À faire ici seulement si la routine relance la collecte dans un conteneur neuf le même jour.
  - **Routine et connecteur.** Le pipeline n'utilise pas le connecteur Supabase : il appelle l'API REST du projet avec la clé de service. Le connecteur ne sert qu'à lire Vault.

### Consignes issues du lot 5

- **Lot 6 (appli)** :
  - **Lecteur.** Le lecteur MP3 du Morning Brief lit `editions.audio_path` (bucket privé `audio`, chemin `AAAA-MM-JJ/<langue>.mp3`) par une URL signée créée avec la session de l'utilisateur, jamais par une URL publique. Un `audio_path` nul : pas de lecteur, sans message d'erreur.
  - **Durée.** La durée n'est pas en base : l'appli la lit dans les métadonnées du fichier (`loadedmetadata`). Les MP3 n'ont pas d'étiquette ID3 ; à débit constant, la durée est juste dès le chargement (à vérifier au premier passage réel pour la concaténation sans ffmpeg).
- **Lot 7 (routine)** :
  - **Ordre.** `brief:verify` → `brief:audio` → `brief:render` → `brief:publish`. `brief:audio` passe avant le rendu pour que l'encart audio du PDF porte la durée, et avant la publication, qui prend les MP3 présents.
  - **Codes de sortie de `brief:audio`.** Quel que soit le code, la routine continue avec `brief:render`. Code 0 : lire `status` dans `audio-report.json` (`degraded` : « audio partiel » dans la notification ; `disabled` : « audio désactivé, clé absente »). Code 1 : « audio en échec, éditions sans lecteur ». Code 2 : entrée invalide, à signaler, sans bloquer le reste.
  - **Prompt de rédaction.** `PROMPT.md` demande un `audioScript` de 350 à 450 mots (environ 3 minutes), en phrases complètes, sans balises ni abréviations ambiguës. Au-delà de 5 000 caractères, l'édition part sans audio.
  - **Variables.** `.env` doit contenir `GOOGLE_TTS_API_KEY` (Vault). `FFMPEG_PATH` est facultatif.
  - **Mise en place.** Suivre `docs/setup-audio.md`, puis cocher sa section 7 au premier passage réel.
  - **`runs`.** La page Santé ne voit pas encore l'étape audio : ajouter `audio-report.json` au bilan de `pipeline/publish/run-summary.ts` (étape `audio`, compteurs `mp3` et `characters`).
  - **Ancien fichier audio.** Code 2 avec « ancien fichier audio impossible à supprimer » : un MP3 ou `audio.json` d'un passage précédent du même jour peut être repris par `brief:render`/`brief:publish` ; le signaler dans le rapport de la routine. Option à trancher au lot 7 : faire lire à `brief:publish` les `editions[].file` d'`audio-report.json` au lieu de tout MP3 présent.

### Consignes issues du lot 6

- **Lot 7 (routine et lancement)** :
  - **Mise en place.** Suivre `docs/setup-web.md` : projet Vercel (dossier `apps/web`, Node 22), variables `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `ALLOWED_EMAIL` (la même adresse que `private.app_settings`) et `SITE_URL`, puis réglages *URL Configuration* et modèle de courriel *Magic Link* de Supabase (lien `token_hash` et code). Cocher sa section 6 au premier passage réel.
  - **Interdits sur Vercel.** Jamais la clé de service (l'appli refuse de démarrer avec une clé `service_role` ou `sb_secret_…`), jamais `FIXTURE` (refusé quand `VERCEL` est présent).
  - **Contrôle du site au lancement.** `npm run web:build && npm run web:e2e` et `npm run web:check-bundle` avant le déploiement, puis, sur le site réel, connexion, lecture du MP3, PDF du jour, case cochée, Thread suivi, page Santé.
  - **Types de la base.** Générer les types TypeScript depuis le projet réel une fois les migrations appliquées, et les comparer aux schémas zod de `apps/web/lib/data/rows.ts` (ce lot n'a pas eu accès au projet).
  - **Étape `audio` dans `runs`.** La page Santé affiche toute étape présente dans `runs.steps`, dans l'ordre `context`, `collect`, `verify`, `audio`, `render`, `publish`, `drive` : l'étape `audio` apparaîtra dès que `pipeline/publish/run-summary.ts` l'écrira (consigne du lot 5). Une ligne `running` de plus de 6 h (depuis `updated_at`) s'affiche « interrompu ».
  - **Notification.** Le site affiche de lui-même la veille avec un bandeau quand l'édition du jour manque, et le bandeau « édition allégée » quand `editions.status = 'light'` : la routine n'a rien à faire de plus pour eux.
  - **Description de Thread.** Colonne `threads.description` absente ; l'ajouter (migration + publish) si on la veut dans la frise, sinon la ligne reste vide.

### Consignes issues du lot 7

- **Lancement (partie B du plan du lot 7)** : suivre `docs/setup.md` dans l'ordre ; ses étapes 11 à 13 décident entre routine Claude Code et routine Cowork.
- **Newsletters** : après le premier envoi de chacune, confirmer le domaine de l'adresse From dans `senders` de `pipeline/config/newsletters.json` (et la requête du filtre Gmail), puis passer `confidence` à `verified` (`docs/setup-newsletters.md`, §3).
- **Modèle de confiance des newsletters (limite connue).**
  - *Copié par le modèle* : la routine (Claude) enregistre chaque message Gmail tel que le connecteur le donne (`newsletters/gmail/<id>.json` : `from`, `subject`, `date`, `text` ou `html`, `authenticationResults` si disponible). Rien ne prouve mécaniquement que cette copie est fidèle ; une erreur ou une injection à cette étape n'est pas détectable hors ligne.
  - *Mécanique* : `brief:newsletters` ne garde que les expéditeurs actifs de `newsletters.json` (adresse à un seul `@`, date au plus 36 h avant et 1 h après le passage), ne convertit que les liens `<a>` visibles (styles masquants retirés avec leur sous-arbre, URL nues retirées), ne déballe que les clés de redirection connues et jamais vers un autre domaine depuis un hôte d'articles, retire les liens de désinscription, et écrit l'en-tête `domain:` de l'éditeur. `brief:verify` ne compte comme lus que les liens `[texte](url)` vers ce domaine ou la liste blanche, avec le paragraphe du lien et le précédent.
  - *DMARC* : un `authenticationResults` présent doit dire `dmarc=pass` aligné sur l'expéditeur ; absent, le message est gardé avec l'avertissement « expéditeur non authentifié ». `requireDmarc` (faux par défaut) le rend obligatoire : à passer à `true` dès que le premier passage réel montre que le connecteur donne l'en-tête (`docs/setup-newsletters.md`, §3).
- **Phase 2** :
  - **Description de Thread.** `threads.description` reste absente : il faudrait changer le schéma `Edition`, une migration, `publish_edition` et l'appli.
  - **Registre TheNewsAPI.** Le persister dans Supabase seulement si un rattrapage doit relancer la collecte dans un conteneur neuf le même jour.
  - **`requireDmarc`.** À passer à `true` dans `pipeline/config/newsletters.json` dès que le premier passage réel montre que la routine enregistre l'en-tête `Authentication-Results` (`docs/setup.md`, étape 12).
  - **PDF et ancien `audio.json`.** Dans le cas rare où `brief:audio` ne peut pas supprimer ses anciens fichiers, `brief:render` peut encore lire un `audio.json` périmé (encart audio du PDF) ; `brief:publish`, lui, ne publie plus que les MP3 annoncés.
- **Phase 2 (consignes du lot 6)** :
  - **Anki.** La synchro lit `vocab_items` à `anki_status = 'queued'` et les passe à `sent` avec la clé de service ; l'appli ne rétrograde jamais un mot `sent`.
  - **Hors ligne.** Pas de service worker en phase 1 : la lecture hors ligne demandera un cache qui se vide à la déconnexion.

**Phase 1 : bilan.** Les sept lots sont en place dans le dépôt. Le pipeline quotidien est complet : contexte, collecte, newsletters converties mécaniquement, rédaction selon `PROMPT.md`, contrôle `brief:verify` (R1 à R12), audio, rendu des cartes et du PDF, publication Supabase et dépôt Drive, notification et ligne `runs`. Une répétition hors ligne de toute la routine sur la fixture couvre ce pipeline. L'appli web est prête : Brief, Threads, Vocab, Archive et Santé, connexion privée, PWA. Au total, 109 fichiers et 1069 tests Vitest, et 44 tests Playwright. Il reste la partie B du lot 7, avec Naïm, dans l'ordre de `docs/setup.md` : comptes et clés, Vault, Vercel, vérifications §16, un premier passage manuel contrôlé avec la mesure du quota Claude, puis la tâche planifiée de 05:13, sans période d'essai. Les consignes de phase 2 sont réunies plus haut : description de Thread, registre TheNewsAPI persisté, Anki, lecture hors ligne et `requireDmarc` à activer.

## 6. Après la phase 1

- **Articles abonnés (20/12/2026, livrés désactivés).** Le Monde et Europresse par l'accès d'école de Naïm : un agent supervisé lui envoie le soir, de son adresse à son adresse, 15 articles au plus (8 Europresse) ; la routine les lit dans les envoyés (`in:sent`), `brief:articles` les recopie mot pour mot dans `out/<date>/articles/*.md`, et `brief:verify` compte un article complet comme lu (R1), même sur un domaine `meta`. Interrupteur `enabled` de `pipeline/config/articles.json`, à `false` jusqu'à l'essai à blanc avec Naïm (`docs/setup-articles.md`, §4). Plan : `2026-12-20-articles-abonnes.md`.
