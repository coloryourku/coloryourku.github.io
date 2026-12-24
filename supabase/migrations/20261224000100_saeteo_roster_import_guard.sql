-- ColorYourKU 추가 migration: 신청 명단 일괄 가져오기(Excel·CSV·Google Forms 공통) 보호, 학부별 집계,
-- Google Forms 연결 설정. 기존 migration은 수정하지 않는다. 기존 테이블·데이터는 바꾸지 않는다(새 설정 테이블 1개 추가).
--
-- - 한 번에 가져오기 1~1000행(기존 200행).
-- - 미리보기 행에 duplicate(같은 이름+뒷자리가 파일 안 또는 다른 신청 ID로 이미 있음)와
--   needs_confirm(이미 참가 확정인 사람의 상태 또는 학부를 바꾸려 함 → 조 배정 해제) 표시.
-- - 등록: needs_confirm 행은 그 행에 confirm_change=true가 있어야만 반영. 없으면 전체 거부(부분 저장 없음).
--   → 파일·폼 응답이 기존 참가 확정 상태를 자동으로 덮어쓰지 않는다.
-- - saeteo_admin_participant_stats: 학부 × 신청 상태 인원(개인 정보 없음).
-- - saeteo_google_form_config: 연결할 폼 ID와 질문 매핑(owner만 변경). 인증 키는 DB가 아니라 Edge Function 비밀값에 둔다.
begin;

create or replace function public.saeteo_admin_preview_participants(p_actor uuid, p_rows jsonb)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$
declare n integer;
begin
  perform public.saeteo_require_admin(p_actor);
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'invalid import payload'; end if;
  n := jsonb_array_length(p_rows);
  if n < 1 or n > 1000 then raise exception 'invalid import size (1-1000 rows)'; end if;
  return (
    with input as (
      select ord, x, public.saeteo_participant_row_errors(x) errs, public.saeteo_participant_division(x) div
      from jsonb_array_elements(p_rows) with ordinality as t(x, ord)
    ), dup as (
      select x->>'application_ref' ref from input group by 1 having count(*) > 1
    ), same_person as (
      select i.ord,
        exists (select 1 from input j where j.ord <> i.ord and cardinality(j.errs) = 0
          and public.saeteo_norm_name(j.x->>'name') = public.saeteo_norm_name(i.x->>'name')
          and j.x->>'phone_last4' = i.x->>'phone_last4') in_file,
        exists (select 1 from public.saeteo_participants p
          where p.name = public.saeteo_norm_name(i.x->>'name') and p.phone_last4 = i.x->>'phone_last4'
            and p.application_ref <> i.x->>'application_ref') in_db
      from input i where cardinality(i.errs) = 0
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'row', i.ord,
      'application_ref', case when cardinality(i.errs) = 0 then i.x->>'application_ref' end,
      'division_code', case when cardinality(i.errs) = 0 then i.div end,
      'result', case
         when cardinality(i.errs) > 0 or d.ref is not null then 'error'
         when p.id is null then 'new'
         when p.name = public.saeteo_norm_name(i.x->>'name') and p.phone_last4 = i.x->>'phone_last4'
           and p.department = btrim(i.x->>'department') and p.application_status = i.x->>'application_status'
           and p.division_code is not distinct from i.div then 'unchanged'
         else 'changed' end,
      'errors', to_jsonb(i.errs || case when d.ref is not null then array['파일 내 신청 ID 중복']::text[] else '{}'::text[] end),
      'changed_fields', case when p.id is not null and cardinality(i.errs) = 0 then to_jsonb(array_remove(array[
          case when p.name <> public.saeteo_norm_name(i.x->>'name') then 'name' end,
          case when p.phone_last4 <> i.x->>'phone_last4' then 'phone_last4' end,
          case when p.department <> btrim(i.x->>'department') then 'department' end,
          case when p.application_status <> i.x->>'application_status' then 'application_status' end,
          case when p.division_code is distinct from i.div then 'division_code' end], null)) end,
      'current', case when p.id is not null and cardinality(i.errs) = 0 then jsonb_build_object(
          'name', p.name, 'phone_last4', p.phone_last4, 'department', p.department,
          'application_status', p.application_status, 'division_code', p.division_code) end,
      'expected_row_version', p.row_version,
      'duplicate', coalesce(s.in_file or s.in_db, false),
      'duplicate_in_file', coalesce(s.in_file, false),
      'duplicate_in_db', coalesce(s.in_db, false),
      'needs_confirm', coalesce(p.application_status = 'confirmed' and cardinality(i.errs) = 0 and d.ref is null
                               and (p.application_status <> (i.x->>'application_status') or p.division_code is distinct from i.div), false),
      'warning', case when s.in_file or s.in_db then '같은 이름+뒷자리 존재(동명이인 가능, 자동 병합 안 함)' end
    ) order by i.ord), '[]'::jsonb)
    from input i
    left join dup d on d.ref = i.x->>'application_ref'
    left join same_person s on s.ord = i.ord
    left join public.saeteo_participants p on p.application_ref = i.x->>'application_ref' and cardinality(i.errs) = 0
  );
end;
$$;

create or replace function public.saeteo_admin_import_participants(p_actor uuid, p_rows jsonb)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  preview jsonb; x jsonb; pv jsonb; i integer := 0; v_div text;
  created integer := 0; updated integer := 0; skipped integer := 0;
  cur public.saeteo_participants%rowtype;
begin
  perform public.saeteo_require_admin(p_actor);
  lock table public.saeteo_participants in share row exclusive mode;
  preview := public.saeteo_admin_preview_participants(p_actor, p_rows);
  if exists (select 1 from jsonb_array_elements(preview) e where e->>'result' = 'error') then
    raise exception 'invalid import: fix error rows first';
  end if;
  for x in select value from jsonb_array_elements(p_rows) loop
    pv := preview -> i; i := i + 1;
    v_div := public.saeteo_participant_division(x);
    if (pv->>'needs_confirm')::boolean and (x->'confirm_change') is distinct from 'true'::jsonb then
      raise exception 'invalid import: row % changes a confirmed participant (status or division); confirm that row explicitly', i;
    end if;
    if pv->>'result' = 'new' then
      if x ? 'expected_row_version' and x->'expected_row_version' <> 'null'::jsonb then
        raise exception 'conflict: row % was deleted or changed', i; end if;
      insert into public.saeteo_participants(application_ref, name, phone_last4, department, application_status, division_code)
      values (x->>'application_ref', public.saeteo_norm_name(x->>'name'), x->>'phone_last4', btrim(x->>'department'),
              x->>'application_status', v_div);
      created := created + 1;
    else
      if (x->>'expected_row_version') is null or (x->>'expected_row_version')::bigint <> (pv->>'expected_row_version')::bigint then
        raise exception 'conflict: row % changed since preview', i; end if;
      if pv->>'result' = 'unchanged' then skipped := skipped + 1; continue; end if;
      select * into cur from public.saeteo_participants where application_ref = x->>'application_ref' for update;
      if cur.application_status = x->>'application_status' and cur.division_code is not distinct from v_div then
        update public.saeteo_participants set name = public.saeteo_norm_name(x->>'name'),
          phone_last4 = x->>'phone_last4', department = btrim(x->>'department')
        where id = cur.id;
      else
        update public.saeteo_participants set application_status = x->>'application_status', division_code = v_div,
          name = public.saeteo_norm_name(x->>'name'), phone_last4 = x->>'phone_last4', department = btrim(x->>'department'),
          group_id = case when x->>'application_status' = 'confirmed' and cur.division_code is not distinct from v_div
                          then group_id else null end
        where id = cur.id;
      end if;
      updated := updated + 1;
    end if;
  end loop;
  perform public.saeteo_audit(p_actor, 'participants.importCommit', 'participant', null, created + updated);
  return jsonb_build_object('created', created, 'updated', updated, 'unchanged', skipped);
end;
$$;

-- 학부 × 상태 인원. 학부 미지정은 division_code null.
create function public.saeteo_admin_participant_stats(p_actor uuid)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$
begin
  perform public.saeteo_require_admin(p_actor);
  return jsonb_build_object(
    'divisions', (select jsonb_agg(jsonb_build_object('code', d.code, 'name', d.name,
        'pending', (select count(*) from public.saeteo_participants p where p.division_code = d.code and p.application_status = 'pending'),
        'confirmed', (select count(*) from public.saeteo_participants p where p.division_code = d.code and p.application_status = 'confirmed'),
        'cancelled', (select count(*) from public.saeteo_participants p where p.division_code = d.code and p.application_status = 'cancelled'))
      order by d.sort_order) from public.saeteo_divisions d),
    'no_division', jsonb_build_object(
        'pending', (select count(*) from public.saeteo_participants where division_code is null and application_status = 'pending'),
        'confirmed', (select count(*) from public.saeteo_participants where division_code is null and application_status = 'confirmed'),
        'cancelled', (select count(*) from public.saeteo_participants where division_code is null and application_status = 'cancelled')),
    'total', (select count(*) from public.saeteo_participants)
  );
end;
$$;

-- ───────── Google Forms 연결 설정(단일 행) ─────────
create table public.saeteo_google_form_config (
  id smallint primary key default 1 check (id = 1),
  form_id text check (form_id ~ '^[A-Za-z0-9_-]{10,200}$'),
  form_title text check (char_length(form_title) <= 300),
  -- {name, phone, division, department}: 각 값은 Google Forms questionId(16진수 문자열) 또는 null
  mapping jsonb not null default '{}'::jsonb check (jsonb_typeof(mapping) = 'object'),
  phone_mode text not null default 'full' check (phone_mode in ('full', 'last4')),
  row_version bigint not null default 1,
  updated_by uuid references public.saeteo_admins(user_id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_synced_at timestamptz,
  last_synced_by uuid references public.saeteo_admins(user_id)
);
insert into public.saeteo_google_form_config(id) values (1);
create trigger saeteo_touch before update on public.saeteo_google_form_config
  for each row execute function public.saeteo_touch_updated_at();
alter table public.saeteo_google_form_config enable row level security;
revoke all on table public.saeteo_google_form_config from public, anon, authenticated, service_role;
grant select, update on table public.saeteo_google_form_config to service_role;

create function public.saeteo_admin_get_form_config(p_actor uuid)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$
begin
  perform public.saeteo_require_admin(p_actor);
  return (select jsonb_build_object('form_id', form_id, 'form_title', form_title, 'mapping', mapping, 'phone_mode', phone_mode,
            'row_version', row_version, 'updated_at', updated_at, 'last_synced_at', last_synced_at)
          from public.saeteo_google_form_config where id = 1);
end;
$$;

-- owner만. 질문 ID 형식·필수 매핑(이름, 전화번호, 학부)을 검사하고 row_version이 맞을 때만 바꾼다.
create function public.saeteo_admin_save_form_config(p_actor uuid, p_expected_version bigint, p_form_id text,
  p_form_title text, p_mapping jsonb, p_phone_mode text)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare k text; v_count integer;
begin
  perform public.saeteo_require_admin(p_actor, true);
  if p_form_id is not null and p_form_id !~ '^[A-Za-z0-9_-]{10,200}$' then raise exception 'invalid form id'; end if;
  if p_mapping is null or jsonb_typeof(p_mapping) <> 'object' then raise exception 'invalid mapping'; end if;
  for k in select jsonb_object_keys(p_mapping) loop
    if k not in ('name', 'phone', 'division', 'department') then raise exception 'invalid mapping key'; end if;
    if jsonb_typeof(p_mapping->k) <> 'null' and (jsonb_typeof(p_mapping->k) <> 'string' or (p_mapping->>k) !~ '^[A-Za-z0-9_-]{1,64}$') then
      raise exception 'invalid mapping value'; end if;
  end loop;
  if p_form_id is not null and (p_mapping->>'name' is null or p_mapping->>'phone' is null or p_mapping->>'division' is null) then
    raise exception 'invalid mapping: name, phone and division questions are required';
  end if;
  if p_phone_mode not in ('full', 'last4') then raise exception 'invalid phone mode'; end if;
  update public.saeteo_google_form_config
     set form_id = p_form_id, form_title = left(p_form_title, 300), mapping = jsonb_strip_nulls(p_mapping),
         phone_mode = p_phone_mode, updated_by = p_actor, row_version = row_version + 1
   where id = 1 and row_version = p_expected_version;
  get diagnostics v_count = row_count;
  if v_count = 0 then raise exception 'conflict: form config changed'; end if;
  perform public.saeteo_audit(p_actor, 'forms.configSave', 'google_form_config', null, 1);
  return public.saeteo_admin_get_form_config(p_actor);
end;
$$;

create function public.saeteo_admin_mark_form_sync(p_actor uuid)
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  perform public.saeteo_require_admin(p_actor);
  -- row_version은 설정 변경(save_form_config)에서만 올린다. 동기화 기록은 설정 충돌로 보지 않는다.
  update public.saeteo_google_form_config set last_synced_at = now(), last_synced_by = p_actor where id = 1;
  perform public.saeteo_audit(p_actor, 'forms.sync', 'google_form_config', null, 1);
end;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.saeteo_admin_preview_participants(uuid,jsonb)',
    'public.saeteo_admin_import_participants(uuid,jsonb)',
    'public.saeteo_admin_participant_stats(uuid)',
    'public.saeteo_admin_get_form_config(uuid)',
    'public.saeteo_admin_save_form_config(uuid,bigint,text,text,jsonb,text)',
    'public.saeteo_admin_mark_form_sync(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;

commit;
