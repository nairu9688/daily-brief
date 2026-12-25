-- Daily Brief — jeton de dépôt accepté aussi dans l'en-tête HTTP X-Depot-Token (suite de 0006_depot_fiches.sql).
-- Le coffre de l'agent externe sait glisser un secret dans un en-tête HTTP au moment de la requête, pas
-- dans le corps JSON : sans cette voie, il devrait écrire le jeton en clair dans un fichier. PostgREST
-- expose les en-têtes de la requête dans le réglage request.headers (objet JSON, noms en minuscules).
-- deposer_fiche et bilan_fiches lisent donc d'abord l'en-tête x-depot-token ; s'il est absent ou vide,
-- elles retombent sur p_token, comme avant. L'en-tête l'emporte : un en-tête faux est refusé même si
-- p_token est bon. La vérification ne change pas (private.depot_token_ok, même message « jeton de dépôt
-- refusé »).
-- Signatures inchangées (mêmes types, même ordre) : on ajoute seulement « default null » à chaque
-- paramètre, pour que PostgREST accepte un appel sans p_token. Aucune nouvelle surcharge : PostgREST
-- trouverait l'appel ambigu.
-- Rejouable : fonctions remplacées, droits repris à zéro.

-- ---------------------------------------------------------------------------------------------
-- 1. Jeton de la requête
-- ---------------------------------------------------------------------------------------------

-- L'en-tête x-depot-token de la requête PostgREST s'il est présent et non vide (espaces retirés autour),
-- sinon p_token. Réglage absent, vide ou JSON illisible : p_token. Ne lève jamais d'erreur.
create or replace function private.depot_token_from_request(p_token text) returns text
language plpgsql stable set search_path = ''
as $$
declare
  v_raw text := current_setting('request.headers', true);
  v_header text;
begin
  if v_raw is not null and btrim(v_raw) <> '' then
    begin
      v_header := btrim((v_raw::json) ->> 'x-depot-token');
    exception when others then
      v_header := null;
    end;
  end if;
  if v_header is not null and v_header <> '' then
    return v_header;
  end if;
  return p_token;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Fonctions ouvertes à l'agent (clé publique + jeton en en-tête, ou p_token en secours)
-- ---------------------------------------------------------------------------------------------
-- Corps identiques à 0006, sauf la ligne du jeton.

-- Dépose une fiche. Réponse : { ok, id, status, duplicate, errors }.
--   - jeton refusé, argument manquant, objet de plus de 300 caractères, corps de plus de 60 000,
--     date hors de [aujourd'hui − 1, aujourd'hui + 2] (heure de Paris), ou plafond de 300 lignes pour la
--     date atteint : { ok: false, id: null, errors: [...] }, rien n'est écrit ;
--   - sinon la fiche est rangée (upsert sur date + empreinte du corps) : status « accepted » (ok: true)
--     ou « rejected » (ok: false, avec les raisons) ; déposer le même corps deux fois rend la même ligne.
-- « security definer » : la fonction écrit dans une table que l'appelant ne peut pas toucher. search_path
-- vide : chaque objet est nommé avec son schéma.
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
  if not private.depot_token_ok(private.depot_token_from_request(p_token)) then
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
create or replace function public.bilan_fiches(p_token text default null, p_date date default null) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_out jsonb;
begin
  if not private.depot_token_ok(private.depot_token_from_request(p_token)) then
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
-- 3. Droits
-- ---------------------------------------------------------------------------------------------
-- Comme 0006. depot_token_from_request n'est appelée que depuis deposer_fiche et bilan_fiches (security
-- definer, donc avec les droits de leur propriétaire) : aucun droit pour anon ni authenticated.

revoke all on function private.depot_token_from_request(text) from public, anon, authenticated;
grant execute on function private.depot_token_from_request(text) to service_role;

revoke all on function public.deposer_fiche(text, date, text, text) from public, anon, authenticated;
revoke all on function public.bilan_fiches(text, date) from public, anon, authenticated;
grant execute on function public.deposer_fiche(text, date, text, text) to anon, authenticated, service_role;
grant execute on function public.bilan_fiches(text, date) to anon, authenticated, service_role;
