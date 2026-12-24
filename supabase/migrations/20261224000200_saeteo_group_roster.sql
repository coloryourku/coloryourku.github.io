-- ColorYourKU 추가 migration: 같은 조 구성원 보기(이메일 인증 + 이름 공개 동의 + 상호 공개).
-- 기존 migration은 수정하지 않는다. 기존 행은 지우지 않고 칸만 추가(기본값: 이메일 없음, 이름 비공개).
--
-- 공개 기준(사용자 승인 2026-12-24):
-- - 이름+뒷자리 조회(group): 본인의 학부, 조, 조 번호, 조원 수만(이름 없음).
-- - 조원 명단: 조 편성 발표 ON + 조원 명단 공개 ON(owner) + 이메일 인증(Supabase Auth 6자리 코드) + 본인이 참가 확정·조 배정.
--   같은 조 참가 확정자만. 이름은 본인이 공개 동의했고 보는 사람도 공개 동의한 경우에만(상호 공개), 나머지는 "비공개 조원".
--   연락처·뒷자리·학과·이메일·신청 ID는 반환하지 않는다.
-- - 이메일은 원문을 저장하지 않고 서버 비밀키 HMAC(64자리 16진수)만 저장한다. 개인정보 활용 동의자만 저장한다.
-- - 조 편성 발표가 꺼지면(명단 변경 포함) 조원 명단 공개도 자동으로 꺼진다.
begin;

alter table public.saeteo_participants
  add column email_hash text check (email_hash ~ '^[0-9a-f]{64}$'),
  add column name_public boolean not null default false;
create index saeteo_participants_email_hash_idx on public.saeteo_participants(email_hash) where email_hash is not null;

alter table public.saeteo_settings
  add column group_roster_enabled boolean not null default false,
  add constraint saeteo_settings_roster_needs_lookup check (not group_roster_enabled or group_lookup_enabled);

-- 조 편성 조회가 꺼지는 모든 경로(발표 취소, 명단 변경 자동 종료, 새 반영)에서 조원 명단 공개도 함께 끈다.
create function public.saeteo_roster_follows_lookup()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if not new.group_lookup_enabled then new.group_roster_enabled := false; end if;
  return new;
end;
$$;
create trigger saeteo_roster_follows_lookup before update on public.saeteo_settings
  for each row execute function public.saeteo_roster_follows_lookup();

-- 행의 동의 정보 반영. name_public 키가 있을 때만: 동의 → 이름 공개 + (이메일이 있으면) 이메일 해시 저장,
-- 비동의 → 이름 비공개 + 이메일 해시 삭제. 키가 없으면 기존 값 유지.
create function public.saeteo_apply_consent(p_id uuid, x jsonb)
returns public.saeteo_participants language plpgsql security invoker set search_path = ''
as $$
declare r public.saeteo_participants%rowtype;
begin
  if x ? 'name_public' then
    update public.saeteo_participants
       set name_public = (x->>'name_public')::boolean,
           email_hash = case when (x->>'name_public')::boolean then coalesce(nullif(x->>'email_hash', ''), email_hash) else null end
     where id = p_id
       and (name_public is distinct from (x->>'name_public')::boolean
         or email_hash is distinct from case when (x->>'name_public')::boolean then coalesce(nullif(x->>'email_hash', ''), email_hash) else null end)
    returning * into r;
  end if;
  if r.id is null then select * into r from public.saeteo_participants where id = p_id; end if;
  return r;
end;
$$;

create or replace function public.saeteo_participant_row_errors(x jsonb)
returns text[] language plpgsql stable security invoker set search_path = ''
as $$
declare e text[] := '{}';
begin
  if jsonb_typeof(x) is distinct from 'object' then return array['행 형식 오류']; end if;
  if jsonb_typeof(x->'application_ref') is distinct from 'string'
     or char_length(x->>'application_ref') not between 1 and 160
     or x->>'application_ref' <> btrim(x->>'application_ref') then e := array_append(e, '신청 ID 오류'::text); end if;
  if jsonb_typeof(x->'name') is distinct from 'string'
     or char_length(btrim(x->>'name')) not between 1 and 40 then e := array_append(e, '이름 오류'::text); end if;
  if jsonb_typeof(x->'phone_last4') is distinct from 'string' or (x->>'phone_last4') !~ '^[0-9]{4}$' then
    e := array_append(e, '전화번호 뒷자리 4개 오류(문자열 4자리)'::text); end if;
  if jsonb_typeof(x->'department') is distinct from 'string'
     or char_length(btrim(x->>'department')) not between 1 and 100 then e := array_append(e, '학과 오류'::text); end if;
  if (x->>'application_status') is null or (x->>'application_status') not in ('pending','confirmed','cancelled') then
    e := array_append(e, '신청 상태 오류(pending/confirmed/cancelled 명시)'::text); end if;
  if x ? 'division' and jsonb_typeof(x->'division') not in ('string','null') then
    e := array_append(e, '학부 오류'::text);
  elsif nullif(btrim(coalesce(x->>'division','')),'') is not null and public.saeteo_division_of(x->>'division') is null then
    e := array_append(e, '학부 오류(바이오의공학부·보건정책관리학부·바이오시스템의과학부·보건환경융합과학부 중 하나)'::text);
  elsif x->>'application_status' = 'confirmed' and public.saeteo_participant_division(x) is null then
    e := array_append(e, '참가 확정자는 학부가 필요합니다(학부 열 또는 학과에 4개 학부 이름)'::text);
  end if;
  if x ? 'name_public' and jsonb_typeof(x->'name_public') <> 'boolean' then
    e := array_append(e, '개인정보 활용 동의 값 오류'::text); end if;
  if x ? 'email_hash' and jsonb_typeof(x->'email_hash') <> 'null'
     and (jsonb_typeof(x->'email_hash') <> 'string' or (x->>'email_hash') !~ '^[0-9a-f]{64}$') then
    e := array_append(e, '이메일 형식 오류'::text); end if;
  return e;
end;
$$;

create or replace function public.saeteo_admin_save_participant(p_actor uuid, p_id uuid, p_expected_version bigint, p_data jsonb)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  cur public.saeteo_participants%rowtype; r public.saeteo_participants%rowtype;
  errs text[]; v_name text; v_ref text; v_status text; v_div text;
begin
  perform public.saeteo_require_admin(p_actor);
  if p_id is null then raise exception 'invalid participant'; end if;
  errs := public.saeteo_participant_row_errors(p_data);
  if cardinality(errs) > 0 then raise exception 'invalid participant: %', array_to_string(errs, ', '); end if;
  v_name := public.saeteo_norm_name(p_data->>'name');
  v_ref := p_data->>'application_ref';
  v_status := p_data->>'application_status';
  v_div := public.saeteo_participant_division(p_data);
  if p_expected_version is null then
    begin
      insert into public.saeteo_participants(id, application_ref, name, phone_last4, department, application_status, division_code)
      values (p_id, v_ref, v_name, p_data->>'phone_last4', btrim(p_data->>'department'), v_status, v_div)
      returning * into r;
    exception when unique_violation then raise exception 'conflict: duplicate application ref or id';
    end;
    r := public.saeteo_apply_consent(r.id, p_data);
    perform public.saeteo_audit(p_actor, 'participants.create', 'participant', r.id, 1);
    return to_jsonb(r) - 'email_hash';
  end if;

  select * into cur from public.saeteo_participants where id = p_id for update;
  if cur.id is null or cur.row_version <> p_expected_version then raise exception 'conflict: participant changed'; end if;
  if cur.application_ref = v_ref and cur.application_status = v_status and cur.division_code is not distinct from v_div then
    update public.saeteo_participants set name = v_name, phone_last4 = p_data->>'phone_last4',
      department = btrim(p_data->>'department')
    where id = p_id returning * into r;
  else
    begin
      update public.saeteo_participants set application_ref = v_ref, application_status = v_status, division_code = v_div,
        name = v_name, phone_last4 = p_data->>'phone_last4', department = btrim(p_data->>'department'),
        group_id = case when v_status = 'confirmed' and cur.division_code is not distinct from v_div then group_id else null end
      where id = p_id returning * into r;
    exception when unique_violation then raise exception 'conflict: duplicate application ref';
    end;
  end if;
  r := public.saeteo_apply_consent(r.id, p_data);
  perform public.saeteo_audit(p_actor, 'participants.save', 'participant', r.id, 1);
  return to_jsonb(r) - 'email_hash';
end;
$$;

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
           and p.division_code is not distinct from i.div
           and not (i.x ? 'name_public' and (p.name_public is distinct from (i.x->>'name_public')::boolean
             or ((i.x->>'name_public')::boolean and nullif(i.x->>'email_hash','') is not null and p.email_hash is distinct from i.x->>'email_hash')
             or (not (i.x->>'name_public')::boolean and p.email_hash is not null))) then 'unchanged'
         else 'changed' end,
      'errors', to_jsonb(i.errs || case when d.ref is not null then array['파일 내 신청 ID 중복']::text[] else '{}'::text[] end),
      'changed_fields', case when p.id is not null and cardinality(i.errs) = 0 then to_jsonb(array_remove(array[
          case when p.name <> public.saeteo_norm_name(i.x->>'name') then 'name' end,
          case when p.phone_last4 <> i.x->>'phone_last4' then 'phone_last4' end,
          case when p.department <> btrim(i.x->>'department') then 'department' end,
          case when p.application_status <> i.x->>'application_status' then 'application_status' end,
          case when p.division_code is distinct from i.div then 'division_code' end,
          case when i.x ? 'name_public' and p.name_public is distinct from (i.x->>'name_public')::boolean then 'name_public' end,
          case when i.x ? 'name_public' and ((i.x->>'name_public')::boolean and nullif(i.x->>'email_hash','') is not null and p.email_hash is distinct from i.x->>'email_hash'
                 or not (i.x->>'name_public')::boolean and p.email_hash is not null) then 'email' end], null)) end,
      'current', case when p.id is not null and cardinality(i.errs) = 0 then jsonb_build_object(
          'name', p.name, 'phone_last4', p.phone_last4, 'department', p.department,
          'application_status', p.application_status, 'division_code', p.division_code,
          'name_public', p.name_public, 'has_email', p.email_hash is not null) end,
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
              x->>'application_status', v_div)
      returning * into cur;
      perform public.saeteo_apply_consent(cur.id, x);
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
      perform public.saeteo_apply_consent(cur.id, x);
      updated := updated + 1;
    end if;
  end loop;
  perform public.saeteo_audit(p_actor, 'participants.importCommit', 'participant', null, created + updated);
  return jsonb_build_object('created', created, 'updated', updated, 'unchanged', skipped);
end;
$$;

-- 이름+뒷자리 조 편성 조회: 학부·조·조 번호·조원 수만. (기존 신청 상태 조회는 그대로)
create or replace function public.saeteo_lookup_participant(p_mode text,p_name text,p_phone text)
returns jsonb language sql stable security invoker set search_path = ''
as $$
  with lookup_config as (
    select registration_lookup_enabled,group_lookup_enabled,group_batch_applied_at
    from public.saeteo_settings where id=1
  ),
  valid_input as (
    select 1
    where p_mode in ('lookup','group')
      and char_length(btrim(p_name)) between 1 and 40
      and p_phone ~ '^[0-9]{4}$'
  ),
  matches as (
    select p.application_status,p.group_id,g.group_name,g.group_code,d.name division_name
    from public.saeteo_participants p
    cross join valid_input
    cross join lookup_config c
    left join public.saeteo_groups g on g.id=p.group_id
    left join public.saeteo_divisions d on d.code=g.division_code
    where p.name=normalize(btrim(p_name),NFC) and p.phone_last4=p_phone
      and ((p_mode='lookup' and c.registration_lookup_enabled)
        or (p_mode='group' and c.group_lookup_enabled and c.group_batch_applied_at is not null))
    limit 2
  )
  select case
    when not exists(select 1 from valid_input) then jsonb_build_object('ok',false,'error','조회할 수 없습니다. 입력 정보를 확인하거나 운영진에게 문의해 주세요.')
    when exists(select 1 from lookup_config c where
      (p_mode='lookup' and not c.registration_lookup_enabled) or
      (p_mode='group' and not c.group_lookup_enabled)) then jsonb_build_object('ok',false,'error','현재 조회 준비 중입니다.')
    when (select count(*) from matches) <> 1 then jsonb_build_object('ok',false,'error','조회할 수 없습니다. 입력 정보를 확인하거나 운영진에게 문의해 주세요.')
    when p_mode='lookup' then jsonb_build_object('ok',true,'items',
      jsonb_build_array(jsonb_build_array('신청 상태',
        case (select application_status from matches)
          when 'pending' then '접수' when 'confirmed' then '참가 확정' when 'cancelled' then '취소' end)))
    when p_mode='group' and exists(select 1 from matches where application_status='confirmed' and group_name is not null)
      then (select jsonb_build_object('ok',true,'items',jsonb_build_array(
              jsonb_build_array('학부',coalesce(m.division_name,'-')),
              jsonb_build_array('조',m.group_name),
              jsonb_build_array('조 번호',m.group_code),
              jsonb_build_array('조원 수',(select count(*) from public.saeteo_participants q
                 where q.group_id=m.group_id and q.application_status='confirmed')::text||'명')))
            from matches m)
    else jsonb_build_object('ok',false,'error','조회할 수 없습니다. 입력 정보를 확인하거나 운영진에게 문의해 주세요.')
  end;
$$;

-- 인증번호를 보낼 대상인지: 이름+뒷자리가 정확히 1명이고, 참가 확정·조 배정, 이메일 해시 일치, 공개 스위치 ON.
create function public.saeteo_roster_candidate(p_name text, p_phone text, p_email_hash text)
returns boolean language sql stable security invoker set search_path = ''
as $$
  select coalesce((select s.group_lookup_enabled and s.group_roster_enabled from public.saeteo_settings s where s.id = 1), false)
    and p_email_hash ~ '^[0-9a-f]{64}$'
    and (select count(*) from public.saeteo_participants p
          where p.name = public.saeteo_norm_name(p_name) and p.phone_last4 = p_phone) = 1
    and exists (select 1 from public.saeteo_participants p
          where p.name = public.saeteo_norm_name(p_name) and p.phone_last4 = p_phone
            and p.application_status = 'confirmed' and p.group_id is not null and p.email_hash = p_email_hash)
    and (select count(*) from public.saeteo_participants p
          where p.email_hash = p_email_hash and p.application_status = 'confirmed' and p.group_id is not null) = 1
$$;

-- 인증된 이메일 해시의 참가자(참가 확정·조 배정, 정확히 1명). 아니면 null.
create function public.saeteo_roster_viewer(p_email_hash text)
returns public.saeteo_participants language sql stable security invoker set search_path = ''
as $$
  select p.* from public.saeteo_participants p
   where p.email_hash = p_email_hash and p.application_status = 'confirmed' and p.group_id is not null
     and (select count(*) from public.saeteo_participants q
           where q.email_hash = p_email_hash and q.application_status = 'confirmed' and q.group_id is not null) = 1
$$;

-- 같은 조 구성원. 이름은 본인 또는 (보는 사람과 그 조원 모두 공개 동의)일 때만.
create function public.saeteo_group_roster(p_email_hash text)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$
declare v public.saeteo_participants%rowtype; s public.saeteo_settings%rowtype;
begin
  select * into s from public.saeteo_settings where id = 1;
  if not (s.group_lookup_enabled and s.group_roster_enabled) then
    return jsonb_build_object('ok', false, 'error', '현재 조원 명단을 볼 수 없습니다.');
  end if;
  v := public.saeteo_roster_viewer(p_email_hash);
  if v.id is null then
    return jsonb_build_object('ok', false, 'error', '조원 명단을 볼 수 없습니다. 운영진에게 문의해 주세요.');
  end if;
  return (
    select jsonb_build_object('ok', true,
      'division', d.name, 'group_name', g.group_name, 'group_code', g.group_code,
      'member_count', (select count(*) from public.saeteo_participants q where q.group_id = v.group_id and q.application_status = 'confirmed'),
      'me_public', v.name_public,
      'members', (select coalesce(jsonb_agg(jsonb_build_object(
            'name', case when m.id = v.id or (v.name_public and m.name_public) then m.name end,
            'me', m.id = v.id) order by (m.id = v.id) desc, (v.name_public and m.name_public) desc,
              case when v.name_public and m.name_public then m.name end, m.id), '[]'::jsonb)
          from public.saeteo_participants m
          where m.group_id = v.group_id and m.application_status = 'confirmed'))
    from public.saeteo_groups g join public.saeteo_divisions d on d.code = g.division_code
    where g.id = v.group_id);
end;
$$;

-- 본인이 이름 공개 동의를 바꾼다(인증된 참가자만, 공개 스위치 ON일 때).
create function public.saeteo_set_name_public(p_email_hash text, p_value boolean)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare v public.saeteo_participants%rowtype;
begin
  if p_value is null then raise exception 'invalid value'; end if;
  if not coalesce((select group_lookup_enabled and group_roster_enabled from public.saeteo_settings where id = 1), false) then
    return jsonb_build_object('ok', false, 'error', '현재 조원 명단을 볼 수 없습니다.');
  end if;
  v := public.saeteo_roster_viewer(p_email_hash);
  if v.id is null then return jsonb_build_object('ok', false, 'error', '조원 명단을 볼 수 없습니다. 운영진에게 문의해 주세요.'); end if;
  update public.saeteo_participants set name_public = p_value where id = v.id and name_public <> p_value;
  return public.saeteo_group_roster(p_email_hash);
end;
$$;

-- owner: 조원 명단 공개 ON/OFF. 조 편성 발표 중일 때만 켤 수 있다.
create function public.saeteo_admin_set_group_roster(p_actor uuid, p_enabled boolean)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
begin
  perform public.saeteo_require_admin(p_actor, true);
  if p_enabled is null then raise exception 'invalid value'; end if;
  if p_enabled and not (select group_lookup_enabled from public.saeteo_settings where id = 1) then
    raise exception 'invalid: publish groups first';
  end if;
  update public.saeteo_settings set group_roster_enabled = p_enabled where id = 1;
  perform public.saeteo_audit(p_actor, case when p_enabled then 'groups.rosterOn' else 'groups.rosterOff' end, 'settings', null, 1);
  return jsonb_build_object('group_roster_enabled', p_enabled);
end;
$$;

-- 폼 연결: 이메일 질문·개인정보 활용 동의 질문도 연결할 수 있다(동의 질문이 있으면 거부 응답만 비공개).
create or replace function public.saeteo_admin_save_form_config(p_actor uuid, p_expected_version bigint, p_form_id text,
  p_form_title text, p_mapping jsonb, p_phone_mode text)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare k text; v_count integer;
begin
  perform public.saeteo_require_admin(p_actor, true);
  if p_form_id is not null and p_form_id !~ '^[A-Za-z0-9_-]{10,200}$' then raise exception 'invalid form id'; end if;
  if p_mapping is null or jsonb_typeof(p_mapping) <> 'object' then raise exception 'invalid mapping'; end if;
  for k in select jsonb_object_keys(p_mapping) loop
    if k not in ('name', 'phone', 'division', 'department', 'email', 'consent') then raise exception 'invalid mapping key'; end if;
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

do $$
declare f text;
begin
  foreach f in array array[
    'public.saeteo_roster_follows_lookup()',
    'public.saeteo_apply_consent(uuid,jsonb)',
    'public.saeteo_participant_row_errors(jsonb)',
    'public.saeteo_admin_save_participant(uuid,uuid,bigint,jsonb)',
    'public.saeteo_admin_preview_participants(uuid,jsonb)',
    'public.saeteo_admin_import_participants(uuid,jsonb)',
    'public.saeteo_lookup_participant(text,text,text)',
    'public.saeteo_roster_candidate(text,text,text)',
    'public.saeteo_roster_viewer(text)',
    'public.saeteo_group_roster(text)',
    'public.saeteo_set_name_public(text,boolean)',
    'public.saeteo_admin_set_group_roster(uuid,boolean)',
    'public.saeteo_admin_save_form_config(uuid,bigint,text,text,jsonb,text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;

-- 공개 설정 표는 anon이 읽을 수 있으므로(조회 열림 여부 표시) 새 스위치도 읽기만 가능. 참가자 표는 기존대로 비공개.
commit;
