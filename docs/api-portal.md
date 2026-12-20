# API publique pour Portal OS

Deux routes JSON en lecture seule, ouvertes sans connexion, pour le launcher Portal OS (Meta Portal). Elles exposent le contenu public du brief, celui que montrent déjà les pages Brief et Archive à un visiteur (lecture publique, `0005_public_read.sql`), et rien d'autre.

Code : `apps/web/app/api/portal/{edition,editions}/route.ts`, mise en forme dans `apps/web/lib/portal.ts`, lecture dans `apps/web/lib/data/` (`getPublicDataSource`). Tests : `apps/web/test/app/portal.test.ts` (mode `FIXTURE=1`).

## `GET /api/portal/edition`

| Paramètre | Valeurs | Par défaut |
|---|---|---|
| `date` | `AAAA-MM-JJ` | la dernière édition publiée de la langue, au plus tard aujourd'hui (heure de Paris) |
| `lang` | `fr`, `en`, `es` | `fr` |

Réponse `200` :

```jsonc
{
  "date": "2026-11-06",
  "lang": "fr",
  "langs": ["fr", "en", "es"],          // langues publiées ce jour-là
  "headline": "…",
  "light": false,                        // édition allégée (spec §12)
  "generatedAt": "2026-11-06T04:41:00.000Z",
  "morningBrief": [{ "lead": "…", "text": "…", "rubric": "…", "storyId": "…" }],   // storyId facultatif
  "sections": [{
    "key": "pol", "title": "Politique",
    "stories": [{
      "id": "2026-11-06-fr-1", "kicker": "…", "title": "…", "summary": "…",
      "stats": [{ "value": "…", "label": "…", "sourceUrl": "https://…" }],          // 0 ou 4
      "quote": { "text": "…", "speaker": "…", "translation": null, "sourceUrl": "https://…" },   // ou null
      "divergences": [{ "metric": "…", "a": { "value": "…", "by": "…" }, "b": { "value": "…", "by": "…" } }],
      "visual": { "type": "map", "caption": "…", "projection": "conic-france", "places": [{ "name": "…", "lon": 2.35, "lat": 48.85 }] },
      "prepa": { "subject": "…", "text": "…" },                                     // ou null
      "sources": [{ "outlet": "Le Monde", "url": "https://…" }]
    }],
    "briefs": [{ "outlet": "…", "title": "…", "url": "https://…" }]
  }],
  "vocab": { "title": "…", "words": [{ "term": "…", "pos": "…", "translation": "…", "example": "…" }] }   // ou null (pas de Vocab)
}
```

`visual` est soit une carte, soit une photo :

- **carte** : `caption`, `projection` (`conic-france`, `conic-europe`, `conic-spain`, `albers-usa`, `world`) et `places` (`name`, `lon`, `lat`, et selon le cas `label`, `value`, `primary`). Aucune géométrie : le fond de carte (world-atlas) n'est pas envoyé, Portal OS dessine ce qu'il veut à partir des lieux, ou affiche seulement la légende.
- **photo** : `query` et `photo` (`src`, `width`, `height`, `author`, `license`, `licenseUrl` ou `null`, `pageUrl`), ou `photo: null` quand aucune photo libre n'a été trouvée (aplat neutre). Les images sont sur `upload.wikimedia.org` / `thumb.wikimedia.org` ; le crédit « Photo : auteur — licence · Wikimedia Commons » doit rester affiché (licences CC BY, CC BY-SA).

## `GET /api/portal/editions`

| Paramètre | Valeurs | Par défaut |
|---|---|---|
| `limit` | entier de 1 à 60 | 14 |

Réponse `200` : les derniers jours publiés, du plus récent au plus ancien.

```json
[{ "date": "2026-11-06", "langs": ["fr", "en", "es"], "light": [] }]
```

`light` liste les langues dont l'édition est allégée. La recherche porte sur les `2 × limit + 31` derniers jours : un trou de publication plus long raccourcit la liste (3 lignes par jour au plus, bien sous la limite de 1 000 lignes de PostgREST).

## Erreurs

Corps `{ "error": "…" }`, sans détail interne :

- `400` : `lang`, `date` ou `limit` invalide (`date=2026-02-30`, `lang=FR`, `limit=0`…) ;
- `404` : aucune édition pour cette date et cette langue (ou rien de publié) ;
- `503` : base indisponible. Seul cas jamais mis en cache (`Cache-Control: no-store`) ; le détail part dans les journaux du serveur.

## En-têtes et cache

- `Access-Control-Allow-Origin: *` (aucun cookie n'est lu ni posé : rien à protéger par CORS). `OPTIONS` répond `204` (`GET, OPTIONS`), mais un `GET` simple n'en a pas besoin.
- `Cache-Control: public, s-maxage=600` : le CDN de Vercel garde la réponse 10 minutes (il consomme `s-maxage` : le client ne reçoit que `cache-control: public`, et `x-vercel-cache` dit `HIT` ou `MISS`).
- Côté serveur, les lectures passent par le cache de données de Next (`unstable_cache`, `revalidate` de 10 minutes, étiquette `editions`, `lib/data/cached.ts`), avec un client Supabase **sans session** (rôle `anon`, sous RLS) : la réponse est la même pour tous. Une nouvelle édition apparaît donc dans l'API en 20 minutes au plus (cache de données puis CDN), contre 2 minutes dans l'appli.
- `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` : une réponse JSON n'a rien à charger. Les en-têtes fixes de `next.config.ts` (`nosniff`, `X-Frame-Options`…) s'appliquent aussi.

## Ce qui n'est jamais exposé

- la page Santé (`runs`) ;
- les Threads : ni le lien d'un sujet vers son Thread, ni le suivi (`followed`) ;
- le Vocab personnel : cases cochées (`selected`), statut Anki, identifiants des mots ;
- l'audio et le PDF (URL signées : pages `/audio/…` et `/pdf/…` seulement), l'`audioScript`, la région ;
- aucune clé ni variable d'environnement : l'API n'utilise que la clé publique, comme le reste de l'appli.

Chaque champ de la réponse est recopié un à un (`lib/portal.ts`) : un champ ajouté plus tard au modèle d'affichage n'apparaît pas dans l'API sans qu'on l'y ajoute.

## Proxy et CSP

`proxy.ts` ne tourne pas sur `/api/portal/…` (exclu de son `matcher`, test dans `test/app/proxy.test.ts`) : pas de rafraîchissement de session, donc jamais de `Set-Cookie`, qui empêcherait le CDN de garder la réponse, et pas de cookie `ed`. Sans le proxy, la route reste publique (seule `/sante` demande une session, `lib/access.ts`). La CSP à nonce des pages ne concerne que les documents HTML de l'appli ; elle ne limite pas les appels que Portal OS fait depuis sa propre origine, que seul CORS régit.

Vérifié sur la préversion Vercel du 20/12/2026, avec les vraies données : édition FR du 19/12 (11 sujets, ≈ 25 Ko), 5 jours avec `limit=5`.

## Essai local

```bash
FIXTURE=1 npm run web:dev
curl -s 'http://localhost:3000/api/portal/edition?lang=en' | head -c 300
curl -s 'http://localhost:3000/api/portal/editions?limit=14'
```
