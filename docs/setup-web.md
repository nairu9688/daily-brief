# Mise en place de l'application web (Vercel)

Ce guide met en ligne l'appli du Daily Brief (spec §5, §8.3 et §14, étape 5). Il se suit une fois, en 15 minutes environ, **après** `docs/setup-supabase.md` (projet, migrations, email autorisé). Rien ici n'est fait par les tests : ils tournent en mode `FIXTURE=1`, sans réseau ni Supabase.

Deux règles valent pour tout le guide :

- **L'appli n'utilise que la clé publique** de Supabase (`anon` ou `sb_publishable_…`). La clé de service (`service_role` ou `sb_secret_…`) ne doit jamais entrer dans Vercel : l'appli refuse de démarrer si on la lui donne par erreur.
- **`FIXTURE=1` n'existe qu'en local.** Ce mode ouvre l'appli comme si l'utilisateur autorisé était connecté (`FIXTURE_VISITOR=1` : comme un visiteur sans session) ; il est refusé sur Vercel, et en production (`next start`) sauf `FIXTURE_ALLOW_START=1`, que seuls les tests de bout en bout posent. Ne jamais définir ces variables dans Vercel.

**Accès.** Le brief est public : sans connexion, on lit le Brief, les éditions archivées, les Threads, le Vocab, l'Archive, et on écoute le MP3 ou télécharge le PDF. La connexion (lien « Se connecter » de l'Archive) est réservée à `ALLOWED_EMAIL` ; elle affiche les actions personnelles (cases du Vocab, « Tout cocher », « Ajouter à Anki », « Suivre ce thread ») et ouvre la page Santé, seule page renvoyée vers `/login` sans session. Cela suppose la migration `0005_public_read.sql` appliquée (`docs/setup-supabase.md` §2) : sans elle, un visiteur voit « Aucune édition publiée ».

## 1. Créer le projet Vercel

1. Sur <https://vercel.com/new>, importer le dépôt GitHub `daily-brief`.
2. *Root Directory* : `apps/web`. Laisser cochée l'option qui inclut les fichiers hors de ce dossier : l'appli importe `packages/schema` et `packages/maps`.
3. *Framework Preset* : Next.js. Laisser les commandes par défaut : Vercel installe depuis la racine (`package-lock.json` des workspaces npm) puis lance `next build`.
4. L'écran d'import n'offre que le bouton *Deploy* : avant de cliquer, ouvrir son panneau *Environment Variables* et y saisir les variables du §2. Si le projet a été déployé sans elles, ce n'est pas grave : ce premier déploiement échoue (ou refuse toute page), et le §4 redéploie une fois les variables renseignées dans *Settings* → *Environment Variables*.
5. Une fois le projet créé : *Settings* → *Build and Deployment* → *Node.js Version* : 22.x (ce réglage n'existe pas sur l'écran d'import), puis redéployer si le premier déploiement a utilisé une autre version.

## 2. Variables d'environnement

Dans le panneau *Environment Variables* de l'écran d'import (§1, étape 4), ou plus tard dans *Settings* → *Environment Variables*, pour *Production* (et *Preview* si besoin) :

| Nom | Valeur | Secret ? |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | `https://<référence>.supabase.co` | non (envoyée au navigateur) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | clé publique du projet (*Project Settings* → *API Keys* : `anon` ou `sb_publishable_…`) | non (publique par nature, protégée par la RLS) |
| `ALLOWED_EMAIL` | la **même** adresse que `private.app_settings` (`docs/setup-supabase.md` §3) | non, mais jamais envoyée au navigateur |
| `SITE_URL` | l'adresse publique du site, en https (`https://daily-brief-xxx.vercel.app` ou le domaine choisi) | non |

C'est la RLS de la base qui protège les données (Santé et écritures ; le contenu est public). `ALLOWED_EMAIL` reste nécessaire : l'appli n'envoie aucun lien magique à une autre adresse (pas d'abus du quota d'envoi de Supabase), n'affiche les actions personnelles qu'à cette adresse, et renvoie vers `/login?erreur=refuse` une session d'une autre adresse qui ouvre Santé. Si les deux adresses diffèrent, personne ne voit Santé ni n'écrit : corriger l'une ou l'autre.

`SITE_URL` fixe l'adresse du lien envoyé par courriel : sans elle, un lien n'est envoyé que depuis `localhost`.

## 3. Réglages d'authentification Supabase

Dans le tableau de bord Supabase, *Authentication* :

1. *URL Configuration* :
   - *Site URL* : la valeur de `SITE_URL` ;
   - *Redirect URLs* : `<SITE_URL>/auth/confirm`, par exemple `https://daily-brief-xxx.vercel.app/auth/confirm` (`SITE_URL` contient déjà `https://`), et `http://localhost:3000/auth/confirm` pour le développement local.

   En développement local, le lien du courriel pointe quand même vers la *Site URL* de production (le modèle utilise `{{ .SiteURL }}`) : saisir alors le **code** du courriel sur `http://localhost:3000/login`.
2. *Emails* → *Magic Link* **et** *Emails* → *Confirm signup* : remplacer les deux modèles par celui-ci, qui donne à la fois un lien et un code. La toute première connexion crée le compte et envoie le modèle *Confirm signup*, pas *Magic Link* : sans ce second remplacement, le premier courriel n'a ni lien `token_hash` ni code.

   ```html
   <h2>Daily Brief</h2>
   <p><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email">Se connecter</a></p>
   <p>Ou saisir ce code dans l'appli : <strong>{{ .Token }}</strong></p>
   ```

   Le lien `token_hash` marche même s'il s'ouvre dans un autre navigateur que celui de la demande. Le **code** sert à l'appli installée sur l'écran d'accueil : sur iPhone, le lien du courriel s'ouvre dans Safari, pas dans l'appli installée, qui garde ses propres cookies.
3. *Sign In / Providers* → *Email* : activé, *Confirm email* activé (déjà fait au guide Supabase). Après la première connexion, désactiver *Allow new users to sign up*.

## 4. Déployer et se connecter

1. *Deployments* → *Redeploy* (ou pousser sur la branche de production).
2. Ouvrir le site : le Brief du jour s'affiche sans connexion, en lecture seule. Avant le premier passage de la routine, la page indique « Aucune édition publiée ».
3. Pour les actions personnelles et Santé : Archive → « Se connecter », saisir l'adresse autorisée, puis ouvrir le lien reçu (ou saisir le code). Les cases du Vocab et « Suivre ce thread » apparaissent ; le lien « Santé → » remplace « Se connecter ».
4. Installer sur l'écran d'accueil : Safari → *Partager* → *Sur l'écran d'accueil* ; Chrome Android → *Installer l'application*. Dans l'appli installée, se connecter avec le **code** du courriel.

## 5. Développement local

```bash
npm install
FIXTURE=1 npm run web:dev          # http://localhost:3000, données de fixtures/, comme l'utilisateur autorisé
FIXTURE=1 FIXTURE_VISITOR=1 npm run web:dev   # idem, comme un visiteur sans session (lecture seule)
FIXTURE=1 FIXTURE_TODAY=2026-11-07 npm run web:dev   # bandeau « brief de la veille »
FIXTURE=1 FIXTURE_LIGHT=fr npm run web:dev           # bandeau « édition allégée » sur FR
```

Avec le vrai projet Supabase, créer `apps/web/.env.local` (ignoré par git) avec `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` et `ALLOWED_EMAIL`, puis `npm run web:dev`.

Contrôles avant un déploiement :

```bash
npm test && npm run typecheck
npm run web:build && npm run web:e2e   # captures à 390 px, clair et sombre (FIXTURE=1)
npm run web:check-bundle               # aucun secret ni nom de variable serveur côté navigateur
```

`web:check-bundle` ne fouille que `.next/static`, le code JavaScript envoyé au navigateur. Il ne voit pas les données que les composants serveur passent en props aux composants clients (elles voyagent dans le HTML et le flux RSC de chaque page) : ce cas est couvert par la règle statique de `apps/web/test/security/static.test.ts` (aucun composant client n'importe les modules de données ou d'authentification) et par la relecture, qui vérifie qu'aucune prop ne porte un secret.

**En-têtes de sécurité.** `next.config.ts` pose `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options` et `Permissions-Policy`, et `proxy.ts` la CSP. HSTS (`Strict-Transport-Security`) n'est pas ajouté par l'appli : Vercel l'envoie déjà sur tous ses domaines en https.

## 6. Écrans, cache et marchés

**Accent de l'édition.** FR bleu, EN vert, ES or (`design/app.css`). La mise en page `(app)/layout.tsx` n'est pas re-rendue lors d'une navigation côté client : l'accent de la coquille (`.app[data-ed]`) est donc un état client (`components/AppShell.tsx`), initialisé par le cookie `ed` et mis à jour par chaque écran d'édition (`<EditionAccent>`) ou au clic sur un onglet. Chaque écran porte aussi son propre `data-ed` (`.ed-screen`), juste dès le rendu serveur. Garde-fou : `e2e/accent.spec.ts` change d'onglet sans recharger et lit les styles calculés, en clair et en sombre.

**Changer d'édition.** Les onglets (`components/EditionTabs.tsx`) préchargent l'écran complet au survol ou au toucher, marquent l'onglet et affichent une barre de progression dès le clic (`NavPending`), et posent le cookie `ed` au clic. Le proxy ne pose le cookie que pour un chargement de page (`Sec-Fetch-Dest: document`) : un préchargement ne change jamais l'édition retenue (Next retire ses en-têtes `RSC`/`Next-Router-Prefetch` avant le proxy). Pas de `loading.tsx` : avec un rendu dynamique, il afficherait un squelette à chaque premier chargement (React retarde la révélation du contenu d'environ 300 ms).

**Cache des éditions.** `lib/data/cached.ts` : `edition(date, langue)` et la dernière date publiée passent par le cache de données de Next (2 minutes, étiquette `editions`), lus avec un client Supabase sans session (contenu public, 0005). Cocher un mot ou « Ajouter à Anki » purge l'étiquette (`updateTag`). L'audio et le PDF ne sont jamais mis en cache (URL signées de 10 minutes, créées à chaque requête).

**API de Portal OS.** `/api/portal/edition` et `/api/portal/editions` : JSON public en lecture seule (contenu du brief seulement), hors du proxy, CORS `*`, `s-maxage=600` et cache de données de 10 minutes. Détail : `docs/api-portal.md`.

**Grand écran.** À partir de 1024 px en paysage (iPad couché, ordinateur) : barre latérale (logo, Brief/Threads/Vocab/Archive, édition, compte), colonne centrale (date longue, puces, sujets), colonne de droite (Morning Brief et lecteur, marchés). La barre d'onglets du bas est masquée. Tout est sous une seule requête média de `globals.css` : le téléphone (390 px) et la tablette en portrait gardent la colonne de la maquette. Captures : `e2e/wide.spec.ts-snapshots/`.

**Compte.** Téléphone : icône dans l'en-tête du Brief (menu `<details>`, sans JavaScript) ; grand écran : bas de la barre latérale. Visiteur : « Se connecter » ; connecté : l'adresse, « Santé → » et « Se déconnecter » (POST `/auth/signout`).

**Marchés.** Neuf instruments (CAC 40, Euro Stoxx 50, IBEX 35, FTSE 100, S&P 500, Nasdaq, Brent, EUR/USD, Bitcoin), dernier cours et variation du jour, « Différé · HH:MM » (heure de Paris du cours le plus récent ; chaque ligne porte l'heure de son cours en infobulle). Brief du jour seulement : bandeau horizontal sous le Morning Brief sur téléphone, tableau dans la colonne de droite sur grand écran.

- *Source* : Yahoo Finance, `https://query1.finance.yahoo.com/v7/finance/spark?symbols=…&range=1d&interval=1d`, gratuit et sans clé, **une seule requête** pour les neuf instruments (≈ 10 Ko, 0,17 s). Évaluation du 2026-11-20, 7 requêtes en tout : Stooq `q/l/?s=^spx&f=sd2t2ohlcp&h&e=csv` répond 404 (point d'accès retiré), `stooq.pl` coupe la connexion, `stooq.com/q/d/l/` renvoie une page de vérification JavaScript (preuve de travail), inutilisable côté serveur ; Yahoo `v8/finance/chart` marche mais demande une requête par instrument ; `v7/finance/spark` rend tout d'un coup (`regularMarketPrice`, `regularMarketChangePercent`, `chartPreviousClose`, `regularMarketTime`). C'est une interface non officielle : elle peut limiter le débit (429) ou changer de forme ; le bloc est alors masqué.
- *Lecture* (`lib/markets/`) : côté serveur seulement (rien à ajouter à la CSP), délai de 2,5 s, 256 Ko au plus, pas de redirection, JSON validé par zod, au moins 4 cours lisibles ; résultat gardé 10 minutes (`unstable_cache`), échec jamais mis en cache et suivi d'une minute sans nouvel essai. Le bloc arrive en flux (`Suspense`) : une source lente ne retarde jamais le brief. Source en panne : rien n'est affiché, l'erreur va dans les journaux du serveur.
- *Tests* : réponse enregistrée `lib/markets/fixture-spark.json` (analyse, formatage, fausse lecture réseau ; aucun réseau dans les tests). En mode `FIXTURE=1`, l'appli affiche cette réponse ; `FIXTURE_MARKETS=off` simule une panne.

## 7. À contrôler sur le vrai service

Ces points ne peuvent pas être vérifiés hors ligne. Ils sont à cocher au premier essai.

- [ ] **Build Vercel.** Le build Turbopack réussit depuis `apps/web` avec les paquets du dépôt (`transpilePackages`) ; la carte du monde (world-atlas 50m) tient dans la fonction serveur.
- [ ] **Jeton.** `getClaims()` renvoie bien `email` pour une session ouverte par lien magique (le proxy et la RLS en dépendent).
- [ ] **Lien et code.** Le lien du courriel ouvre une session (`/auth/confirm?token_hash=…`) ; le code à 6 chiffres aussi, depuis l'appli installée.
- [ ] **Visiteur.** Dans une fenêtre privée, sans session : Brief, édition archivée, Threads, Vocab et Archive s'affichent, sans cases ni « Suivre ce thread » ; le MP3 se lit et « PDF du jour » se télécharge (URL signée créée avec la clé publique) ; `/sante` renvoie vers `/login`.
- [ ] **Autre adresse.** Une autre adresse ne reçoit aucun courriel ; une session d'une autre adresse lit le brief en lecture seule et `/sante` la renvoie vers `/login?erreur=refuse`.
- [ ] **Écritures.** Cocher un mot, « Ajouter à Anki » et « Suivre ce thread » écrivent en base ; aucune autre écriture n'est possible (RLS).
- [ ] **Audio.** Le lecteur joue le MP3 par l'URL signée (redirection de `/audio/<date>/<langue>`) et affiche sa durée ; la console ne montre aucune violation de CSP (`media-src` contient l'origine Supabase). Vérifier aussi un MP3 concaténé sans ffmpeg (consigne du lot 5).
- [ ] **PDF.** « PDF du jour » télécharge `Daily Brief AAAA-MM-JJ.pdf`.
- [ ] **Photos.** Une photo Wikimedia Commons s'affiche, avec « Photo : auteur — licence · Wikimedia Commons » (CSP `img-src https://upload.wikimedia.org https://thumb.wikimedia.org`).
- [ ] **CSP.** Aucune violation dans la console, sur chaque écran, en production.
- [ ] **Cookies.** Les cookies de session et `ed` portent `Secure` en https.
- [ ] **Accent.** Sur iPhone et iPad, changer d'onglet FR → EN → ES sans recharger : logo, numéros du Morning Brief, kicker des cartes et onglet prennent chaque fois la couleur de l'édition ; recharger garde la dernière édition.
- [ ] **Changement d'édition.** Le clic montre aussitôt la barre de progression et l'onglet marqué ; au survol (ordinateur) l'édition suivante s'ouvre presque instantanément.
- [ ] **Grand écran.** iPad couché et ordinateur : barre latérale, trois colonnes, pas de barre d'onglets ; iPad debout : colonne du téléphone.
- [ ] **Marchés.** Le bloc s'affiche avec des cours du jour depuis Vercel (Yahoo peut refuser les IP de centres de données : sinon, le bloc reste masqué et un avertissement « marchés indisponibles » apparaît dans les journaux).
- [ ] **Cache.** Une édition publiée apparaît en deux minutes au plus ; cocher un mot du Vocab est visible aussitôt après rechargement.
- [ ] **API de Portal OS.** `curl -i <SITE_URL>/api/portal/edition` renvoie la dernière édition FR avec `access-control-allow-origin: *`, sans `set-cookie` ; Vercel garde `s-maxage=600` pour son CDN et ne renvoie au client que `cache-control: public` ; un second appel montre `x-vercel-cache: HIT`.
- [ ] **PWA.** L'installation fonctionne sur iPhone et Android ; l'icône et la couleur de fond sont correctes.
