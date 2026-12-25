-- Daily Brief — dépôt des fiches abonnés par l'agent externe (docs/superpowers/plans/2026-12-25-depot-supabase.md).
-- L'agent qui lit Le Monde, Europresse, e-sidoc et Cafeyn n'envoie plus ses fiches par e-mail : il les
-- dépose ici, une par appel HTTP, avec la seule clé PUBLIQUE du projet (rôle anon) et un jeton de dépôt.
-- La clé publique est livrée avec l'appli web : la RLS seule ne doit donc laisser personne écrire. Les
-- écritures passent par public.deposer_fiche (security definer), qui vérifie le jeton contre son
-- empreinte SHA-256 rangée dans private.app_settings (clé depot_fiches_token_sha256). Sans empreinte,
-- tout dépôt est refusé. La table public.fiches_abonnes reste privée : ni lecture ni écriture pour anon
-- ou authenticated, même avec la lecture publique de 0005. Le pipeline (clé service) relit les fiches
-- par public.fiches_du_jour. Le verdict final reste celui de `brief:articles` (TypeScript) : les contrôles
-- ci-dessous n'en reprennent que l'essentiel, pour répondre tout de suite à l'agent.
-- Rejouable : table et index « if not exists », fonctions remplacées, droits repris à zéro.
-- Aucune extension : sha256() et gen_random_uuid() sont dans le cœur de Postgres (13 et plus).

-- ---------------------------------------------------------------------------------------------
-- 1. Table des dépôts
-- ---------------------------------------------------------------------------------------------

create table if not exists public.fiches_abonnes (
  id uuid primary key default gen_random_uuid(),
  -- Date D du brief auquel la fiche sert.
  date date not null,
  subject text not null,
  -- Corps exact déposé : en-tête de huit clés, ligne ---, fiche d'analyse.
  body text not null,
  -- Empreinte SHA-256 (hexadécimal) du corps : le même dépôt deux fois ne fait qu'une ligne.
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  received_at timestamptz not null default now(),
  status text not null check (status in ('accepted', 'rejected')),
  -- Raisons du refus (tableau de textes) ; vide pour une fiche acceptée.
  errors jsonb not null default '[]'::jsonb check (jsonb_typeof(errors) = 'array'),
  constraint fiches_abonnes_date_sha256_key unique (date, sha256)
);
create index if not exists fiches_abonnes_date_received_idx on public.fiches_abonnes (date, received_at, id);

-- RLS active et aucune politique : seuls service_role (qui contourne la RLS) et le propriétaire des
-- fonctions ci-dessous y accèdent. Supabase accorde par défaut tous les droits à anon et
-- authenticated : on les retire explicitement.
alter table public.fiches_abonnes enable row level security;
revoke all on public.fiches_abonnes from public, anon, authenticated;
grant all on public.fiches_abonnes to service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. Jeton de dépôt
-- ---------------------------------------------------------------------------------------------
-- Le jeton en clair est rangé dans Vault (DEPOT_FICHES_TOKEN) et donné à l'agent ; seule son empreinte
-- est ici. Procédure : docs/setup-articles.md, §7. Cette migration n'écrit aucune empreinte : tant que
-- Naïm ne l'a pas posée, tout dépôt est refusé.

-- Vrai si l'empreinte SHA-256 du jeton est l'empreinte enregistrée. Empreinte absente, vide ou mal
-- formée, jeton absent ou de moins de 32 caractères : faux. La comparaison porte sur les 32 octets
-- des deux empreintes, sans sortie anticipée (temps à peu près constant).
create or replace function private.depot_token_ok(p_token text) returns boolean
language plpgsql stable set search_path = ''
as $$
declare
  v_stored text;
  v_expected bytea;
  v_given bytea;
  v_diff integer := 0;
begin
  select lower(btrim(s.value)) into v_stored from private.app_settings s where s.key = 'depot_fiches_token_sha256';
  if v_stored is null or v_stored !~ '^[0-9a-f]{64}$' then
    return false;
  end if;
  if p_token is null or char_length(p_token) < 32 then
    return false;
  end if;
  v_expected := decode(v_stored, 'hex');
  v_given := sha256(convert_to(p_token, 'UTF8'));
  for i in 0..31 loop
    v_diff := v_diff | (get_byte(v_expected, i) # get_byte(v_given, i));
  end loop;
  return v_diff = 0;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. Contrôles d'une fiche (miroir réduit de pipeline/articles/parse.ts)
-- ---------------------------------------------------------------------------------------------
-- Tableau JSON des erreurs (vide : fiche acceptée). Objet : `[DB-article] D · <Source> · <Titre>`, D = p_date,
-- jamais « bilan ». Corps : lignes vides de tête, huit clés `Clé: valeur` (chacune une fois, aucune autre,
-- aucune vide), une ligne ---, un texte non vide ; Date AAAA-MM-JJ et pas après D, Langue, Rubrique,
-- Complet de la liste, URL https:// ou mot d'accès. brief:articles refait tous ces contrôles, et d'autres
-- (média, accès, doublons, plafonds) : c'est lui qui tranche.
create or replace function private.fiche_errors(p_date date, p_subject text, p_body text) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  keys constant text[] := array['Source', 'Titre', 'Auteur', 'Date', 'Langue', 'URL', 'Rubrique', 'Complet'];
  rubriques constant text[] := array['politique', 'international', 'économie', 'entreprise', 'droit', 'tech', 'environnement', 'culture', 'sport'];
  v_d text := to_char(p_date, 'YYYY-MM-DD');
  errs jsonb := '[]'::jsonb;
  subj text := btrim(p_subject, E' \t\n\r');
  m text[];
  parts text[];
  lines text[];
  n integer;
  i integer := 1;
  line text;
  kv text[];
  vals jsonb := '{}'::jsonb;
  k text;
  v text;
  missing text[];
  found_sep boolean := false;
  d date;
begin
  -- Objet
  m := regexp_match(subj, '^\[DB-article\] (\d{4}-\d{2}-\d{2}) · (.+)$');
  if m is null then
    errs := errs || to_jsonb(format('objet illisible : « %s » (attendu : [DB-article] %s · <Source> · <Titre>)', left(subj, 80), v_d));
  else
    if m[1] <> v_d then
      errs := errs || to_jsonb(format('objet daté du %s (attendu : %s, la date p_date)', m[1], v_d));
    end if;
    if lower(btrim(m[2])) = 'bilan' then
      errs := errs || to_jsonb('le bilan ne se dépose pas : appeler bilan_fiches'::text);
    else
      parts := string_to_array(m[2], ' · ');
      if coalesce(array_length(parts, 1), 0) < 2 or exists (select 1 from unnest(parts) p where btrim(p) = '') then
        errs := errs || to_jsonb('objet : « <Source> · <Titre> » attendu après la date'::text);
      end if;
    end if;
  end if;

  -- En-tête : la première erreur arrête la lecture, comme dans parse.ts.
  lines := string_to_array(replace(replace(p_body, E'\r\n', E'\n'), E'\r', E'\n'), E'\n');
  n := coalesce(array_length(lines, 1), 0);
  while i <= n and btrim(lines[i], E' \t') = '' loop
    i := i + 1;
  end loop;
  while i <= n loop
    line := lines[i];
    if btrim(line, E' \t') = '---' then
      found_sep := true;
      exit;
    end if;
    kv := regexp_match(line, '^([A-Za-zÀ-ÿ]+):[ \t]*(.*)$');
    if kv is null then
      return errs || to_jsonb(format('ligne d’en-tête illisible : « %s »', left(line, 60)));
    end if;
    k := kv[1];
    if not (k = any (keys)) then
      return errs || to_jsonb(format('clé inconnue : %s', k));
    end if;
    if vals ? k then
      return errs || to_jsonb(format('clé en double : %s', k));
    end if;
    vals := vals || jsonb_build_object(k, regexp_replace(kv[2], '\s+$', ''));
    i := i + 1;
  end loop;
  if not found_sep then
    return errs || to_jsonb('séparateur --- absent'::text);
  end if;
  select array_agg(x) into missing from unnest(keys) x where coalesce(vals ->> x, '') = '';
  if missing is not null then
    return errs || to_jsonb(format('clé absente ou vide : %s', array_to_string(missing, ', ')));
  end if;

  v := vals ->> 'Date';
  d := null;
  if v ~ '^\d{4}-\d{2}-\d{2}$' then
    begin
      d := v::date;
      if to_char(d, 'YYYY-MM-DD') <> v then
        d := null;
      end if;
    exception when others then
      d := null;
    end;
  end if;
  if d is null then
    errs := errs || to_jsonb(format('Date « %s » (AAAA-MM-JJ attendu)', left(v, 40)));
  elsif d > p_date then
    errs := errs || to_jsonb(format('article daté du %s (après le brief du %s)', v, v_d));
  end if;
  v := lower(vals ->> 'Langue');
  if v not in ('fr', 'en', 'es') then
    errs := errs || to_jsonb(format('Langue « %s » (fr, en ou es)', left(vals ->> 'Langue', 40)));
  end if;
  -- lower() ne touche pas forcément aux lettres accentuées (selon la collation) : « É » est ramené à la main.
  v := replace(lower(vals ->> 'Rubrique'), 'É', 'é');
  if not (v = any (rubriques)) then
    errs := errs || to_jsonb(format('Rubrique « %s » hors liste', left(vals ->> 'Rubrique', 40)));
  end if;
  v := lower(vals ->> 'Complet');
  if v not in ('oui', 'non') then
    errs := errs || to_jsonb(format('Complet « %s » (oui ou non)', left(vals ->> 'Complet', 40)));
  end if;
  v := vals ->> 'URL';
  if lower(btrim(v)) not in ('europresse', 'e-sidoc', 'esidoc', 'cafeyn') and v !~* '^https://[^\s/?#]+\.[^\s/?#]+(?:[/?#]\S*)?$' then
    errs := errs || to_jsonb(format('URL « %s » (https://…, europresse, e-sidoc ou cafeyn)', left(v, 80)));
  end if;
  if not exists (select 1 from unnest(lines[i + 1:n]) l where btrim(l, E' \t') <> '') then
    errs := errs || to_jsonb('texte vide'::text);
  end if;
  return errs;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Fonctions ouvertes à l'agent (clé publique + jeton)
-- ---------------------------------------------------------------------------------------------

-- Dépose une fiche. Réponse : { ok, id, status, duplicate, errors }.
--   - jeton refusé, argument manquant, objet de plus de 300 caractères, corps de plus de 60 000,
--     date hors de [aujourd'hui − 1, aujourd'hui + 2] (heure de Paris), ou plafond de 300 lignes pour la
--     date atteint : { ok: false, id: null, errors: [...] }, rien n'est écrit ;
--   - sinon la fiche est rangée (upsert sur date + empreinte du corps) : status « accepted » (ok: true)
--     ou « rejected » (ok: false, avec les raisons) ; déposer le même corps deux fois rend la même ligne.
-- « security definer » : la fonction écrit dans une table que l'appelant ne peut pas toucher. search_path
-- vide : chaque objet est nommé avec son schéma.
-- Paramètres « default null » depuis 0007_jeton_entete.sql (jeton possible en en-tête) : Postgres refuse de
-- retirer un défaut par « create or replace », 0006 doit donc les garder pour rester rejouable après 0007.
create or replace function public.deposer_fiche(p_token text default null, p_date date default null, p_subject text default null, p_body text default null) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Europe/Paris')::date;
  v_sha text;
  v_existing uuid;
  v_count integer;
  v_errors jsonb;
  v_status text;
  v_id uuid;
  refuse jsonb := jsonb_build_object('ok', false, 'id', null);
begin
  if not private.depot_token_ok(p_token) then
    return refuse || jsonb_build_object('errors', jsonb_build_array('jeton de dépôt refusé'));
  end if;
  if p_date is null or p_subject is null or p_body is null then
    return refuse || jsonb_build_object('errors', jsonb_build_array('p_date, p_subject et p_body sont obligatoires'));
  end if;
  if char_length(p_subject) > 300 then
    return refuse || jsonb_build_object('errors', jsonb_build_array(format('objet trop long (%s caractères, 300 au plus)', char_length(p_subject))));
  end if;
  if char_length(p_body) > 60000 then
    return refuse || jsonb_build_object('errors', jsonb_build_array(format('corps trop long (%s caractères, 60000 au plus ; jamais tronqué)', char_length(p_body))));
  end if;
  if p_date < v_today - 1 or p_date > v_today + 2 then
    return refuse || jsonb_build_object('errors', jsonb_build_array(format(
      'date %s hors de la fenêtre [%s, %s] (heure de Paris)',
      to_char(p_date, 'YYYY-MM-DD'), to_char(v_today - 1, 'YYYY-MM-DD'), to_char(v_today + 2, 'YYYY-MM-DD'))));
  end if;

  v_sha := encode(sha256(convert_to(p_body, 'UTF8')), 'hex');
  -- Deux dépôts simultanés pour la même date passent l'un après l'autre (plafond exact).
  perform pg_advisory_xact_lock(hashtextextended('deposer_fiche:' || to_char(p_date, 'YYYY-MM-DD'), 0));
  select f.id into v_existing from public.fiches_abonnes f where f.date = p_date and f.sha256 = v_sha;
  if v_existing is null then
    select count(*) into v_count from public.fiches_abonnes f where f.date = p_date;
    if v_count >= 300 then
      return refuse || jsonb_build_object('errors', jsonb_build_array(format('plafond atteint : 300 fiches déposées pour le %s', to_char(p_date, 'YYYY-MM-DD'))));
    end if;
  end if;

  v_errors := private.fiche_errors(p_date, p_subject, p_body);
  v_status := case when jsonb_array_length(v_errors) = 0 then 'accepted' else 'rejected' end;
  -- Un nouveau dépôt du même corps garde la ligne et son heure de réception (ordre des plafonds inchangé).
  insert into public.fiches_abonnes as f (date, subject, body, sha256, status, errors)
  values (p_date, p_subject, p_body, v_sha, v_status, v_errors)
  on conflict (date, sha256) do update set subject = excluded.subject, status = excluded.status, errors = excluded.errors
  returning f.id into v_id;
  return jsonb_build_object('ok', v_status = 'accepted', 'id', v_id, 'status', v_status, 'duplicate', v_existing is not null, 'errors', v_errors);
end;
$$;

-- Bilan d'une date, pour que l'agent vérifie son travail : totaux, fiches acceptées par langue et par
-- rubrique (valeurs de l'en-tête, en minuscules), et les 50 derniers refus avec leurs raisons.
-- Paramètres « default null » depuis 0007_jeton_entete.sql (jeton possible en en-tête) : Postgres refuse de
-- retirer un défaut par « create or replace », 0006 doit donc les garder pour rester rejouable après 0007.
create or replace function public.bilan_fiches(p_token text default null, p_date date default null) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_out jsonb;
begin
  if not private.depot_token_ok(p_token) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array('jeton de dépôt refusé'));
  end if;
  with depots as (
    select f.id, f.subject, f.status, f.errors, f.received_at,
           lower(substring(f.body from '(?n)^[ \t]*Langue:[ \t]*([^\r\n]*?)[ \t\r]*$')) as langue,
           replace(lower(substring(f.body from '(?n)^[ \t]*Rubrique:[ \t]*([^\r\n]*?)[ \t\r]*$')), 'É', 'é') as rubrique
    from public.fiches_abonnes f where f.date = p_date
  ),
  per_rubric as (
    select langue, rubrique, count(*)::int as n from depots where status = 'accepted' group by langue, rubrique
  ),
  per_lang as (
    select langue, jsonb_object_agg(rubrique, n order by rubrique) as rubriques from per_rubric group by langue
  )
  select jsonb_build_object(
    'ok', true,
    'date', to_char(p_date, 'YYYY-MM-DD'),
    'total', (select count(*)::int from depots),
    'accepted', (select count(*)::int from depots where status = 'accepted'),
    'rejected', (select count(*)::int from depots where status = 'rejected'),
    'plafond', 300,
    'par_langue', coalesce((select jsonb_object_agg(langue, rubriques) from per_lang), '{}'::jsonb),
    'refus', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'subject', left(r.subject, 300), 'errors', r.errors) order by r.received_at desc, r.id)
      from (select * from depots where status = 'rejected' order by received_at desc, id limit 50) r
    ), '[]'::jsonb)
  ) into v_out;
  return v_out;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Lecture par le pipeline (clé service seulement)
-- ---------------------------------------------------------------------------------------------

-- Une page des fiches acceptées d'une date, par ordre de réception : { fiches: [{ id, subject, body,
-- received_at }], rejected: <nombre de dépôts refusés ce jour-là> }. p_limit est ramené entre 1 et 50.
create or replace function public.fiches_du_jour(p_date date, p_offset integer, p_limit integer) returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object(
    'fiches', coalesce((
      select jsonb_agg(jsonb_build_object('id', f.id, 'subject', f.subject, 'body', f.body, 'received_at', f.received_at) order by f.received_at, f.id)
      from (
        select * from public.fiches_abonnes x
        where x.date = p_date and x.status = 'accepted'
        order by x.received_at, x.id
        offset greatest(coalesce(p_offset, 0), 0) limit least(greatest(coalesce(p_limit, 50), 1), 50)
      ) f
    ), '[]'::jsonb),
    'rejected', (select count(*)::int from public.fiches_abonnes x where x.date = p_date and x.status = 'rejected')
  );
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Droits
-- ---------------------------------------------------------------------------------------------
-- deposer_fiche et bilan_fiches : les seules fonctions de public exécutables par anon et authenticated.
-- fiches_du_jour : clé service seulement. Fonctions privées : personne d'autre que leur propriétaire
-- (appelées depuis les fonctions security definer ci-dessus) et service_role.

revoke all on function private.depot_token_ok(text) from public, anon, authenticated;
revoke all on function private.fiche_errors(date, text, text) from public, anon, authenticated;
grant execute on function private.depot_token_ok(text) to service_role;
grant execute on function private.fiche_errors(date, text, text) to service_role;

revoke all on function public.deposer_fiche(text, date, text, text) from public, anon, authenticated;
revoke all on function public.bilan_fiches(text, date) from public, anon, authenticated;
revoke all on function public.fiches_du_jour(date, integer, integer) from public, anon, authenticated;
grant execute on function public.deposer_fiche(text, date, text, text) to anon, authenticated, service_role;
grant execute on function public.bilan_fiches(text, date) to anon, authenticated, service_role;
grant execute on function public.fiches_du_jour(date, integer, integer) to service_role;
