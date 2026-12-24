-- ColorYourKU 추가 migration: 보건과학대학 4개 학부별 조 편성.
-- 기존 migration(20261223000000, 20261223000100)은 수정하지 않는다. 테이블을 초기화하거나 참가자 행을 지우지 않는다.
--
-- 설계
-- - saeteo_divisions: 학부 고유 코드(BME/HPM/BSM/HES)와 이름. 코드가 내부 식별자다.
-- - 참가자·조에 division_code 연결. 조는 (학부 코드, 조 코드)로 구분하므로 학부마다 같은 조 번호를 쓸 수 있다.
-- - 복합 외래키 (group_id, division_code) → 조(id, division_code): 참가자와 조의 학부가 다르면 DB가 거부한다.
-- - 학부별 일괄 반영: 해당 학부의 참가 확정자 전원을 한 번에 교체(단일 트랜잭션). 다른 학부 배정은 건드리지 않는다.
-- - 기존 전체 일괄 반영(saeteo_apply_group_batch)과 owner 전체 발표(saeteo_set_group_publication)는 같은 이름·인자로 유지하며
--   이제 4개 학부 전체에 대해 동작한다. 발표는 학부가 있는 확정자 전원이 배정되고 모든 학부 반영이 유효할 때만 가능하다.
--
-- 기존 데이터 처리(데이터 삭제 없음)
-- - 참가자 학부: department 글자가 학부 이름과 공백 무시 정확히 같을 때만 채운다. 그 외는 비워 둔다(운영진이 지정).
-- - 학부를 정할 수 없는 기존 조 배정은 해제(group_id=null)하고 조 발표를 닫는다. 참가자 행과 조 행은 남긴다.
-- - 학부 없는 기존 조(legacy)는 그대로 두되 새 참가자에게 배정될 수 없다.
-- 오류 메시지 접두사는 Edge Function이 HTTP 상태로 변환한다('invalid' 400, 'stale group preview' 409 등).
begin;

-- ───────── 학부 ─────────
create table public.saeteo_divisions (
  code text primary key check (code ~ '^[A-Z]{2,8}$'),
  name text not null unique check (char_length(name) between 1 and 40 and name = btrim(name)),
  sort_order smallint not null unique,
  created_at timestamptz not null default now()
);
insert into public.saeteo_divisions(code,name,sort_order) values
  ('BME','바이오의공학부',10),
  ('HPM','보건정책관리학부',20),
  ('BSM','바이오시스템의과학부',30),
  ('HES','보건환경융합과학부',40);

-- 학부별 조 편성 반영 상태. revision은 학부별 미리보기 낡음 확인, applied_at은 유효한 학부 반영 시각.
create table public.saeteo_division_group_state (
  division_code text primary key references public.saeteo_divisions(code),
  revision bigint not null default 0 check (revision >= 0),
  applied_at timestamptz,
  updated_at timestamptz not null default now()
);
insert into public.saeteo_division_group_state(division_code) select code from public.saeteo_divisions;

-- 학부 문자열(코드 또는 이름, 공백 무시) → 코드. 일치하지 않으면 null.
create function public.saeteo_division_of(p text)
returns text language sql stable security invoker set search_path = ''
as $$
  select d.code from public.saeteo_divisions d
  where p is not null and (d.code = upper(btrim(p))
     or regexp_replace(d.name,'\s','','g') = regexp_replace(normalize(p,NFC),'\s','','g'))
  limit 1
$$;

-- ───────── 참가자·조에 학부 연결 ─────────
alter table public.saeteo_participants add column division_code text references public.saeteo_divisions(code);
alter table public.saeteo_groups add column division_code text references public.saeteo_divisions(code);

-- 기존 참가자: 학과 글자가 학부 이름과 같을 때만 채움(추측 매핑 없음)
update public.saeteo_participants p set division_code = public.saeteo_division_of(p.department)
where p.division_code is null and public.saeteo_division_of(p.department) is not null;

-- 기존 조: 배정된 참가자 전원이 같은 학부일 때만 그 학부로 지정
update public.saeteo_groups g set division_code = x.dc
from (
  select group_id, min(division_code) dc from public.saeteo_participants
  where group_id is not null group by group_id
  having count(distinct division_code) = 1 and count(*) = count(division_code)
) x
where g.id = x.group_id;

-- 학부가 맞지 않거나 정할 수 없는 기존 배정은 해제하고 발표를 닫는다(행 삭제 없음).
do $$
declare cleared integer;
begin
  update public.saeteo_participants p set group_id = null
  from public.saeteo_groups g
  where g.id = p.group_id and (p.division_code is null or g.division_code is distinct from p.division_code);
  get diagnostics cleared = row_count;
  if cleared > 0 then
    update public.saeteo_settings
    set group_lookup_enabled = false, group_revision = group_revision + 1, group_batch_applied_at = null
    where id = 1;
  end if;
  -- 남은 배정이 유효한 전체 반영이었다면 학부별 상태에도 같은 반영 시각을 기록
  update public.saeteo_division_group_state st set applied_at = s.group_batch_applied_at
  from public.saeteo_settings s where s.id = 1 and s.group_batch_applied_at is not null;
end;
$$;

-- 조 식별: 학부 코드 + 조 코드. 학부마다 같은 조 코드 허용.
alter table public.saeteo_groups drop constraint saeteo_groups_group_code_key;
alter table public.saeteo_groups add constraint saeteo_groups_division_code_key unique (division_code, group_code);
alter table public.saeteo_groups add column group_key text
  generated always as (coalesce(division_code,'LEGACY') || ':' || group_code) stored;
alter table public.saeteo_groups add constraint saeteo_groups_group_key_key unique (group_key);
alter table public.saeteo_groups add constraint saeteo_groups_id_division_key unique (id, division_code);
-- 새 조는 반드시 학부를 가진다. 학부 없는 기존 조는 검사하지 않음(NOT VALID); 없으면 바로 검증.
alter table public.saeteo_groups add constraint saeteo_groups_division_required check (division_code is not null) not valid;

-- 참가자와 조의 학부 일치: 조가 있으면 학부가 있어야 하고, (조, 학부) 쌍이 실제 조와 같아야 한다.
alter table public.saeteo_participants add constraint saeteo_participants_group_needs_division
  check (group_id is null or division_code is not null);
alter table public.saeteo_participants add constraint saeteo_participants_group_division_fkey
  foreign key (group_id, division_code) references public.saeteo_groups(id, division_code)
  on update restrict on delete set null (group_id);
-- 참가 확정자는 학부가 있어야 한다. 학부 없는 기존 확정자는 검사하지 않음(NOT VALID); 수정할 때 학부를 지정해야 한다.
alter table public.saeteo_participants add constraint saeteo_participants_confirmed_division
  check (application_status <> 'confirmed' or division_code is not null) not valid;

do $$
begin
  if not exists (select 1 from public.saeteo_groups where division_code is null) then
    alter table public.saeteo_groups validate constraint saeteo_groups_division_required;
  end if;
  if not exists (select 1 from public.saeteo_participants where application_status = 'confirmed' and division_code is null) then
    alter table public.saeteo_participants validate constraint saeteo_participants_confirmed_division;
  end if;
end;
$$;

create index saeteo_participants_division_idx on public.saeteo_participants (division_code, application_status);
create index saeteo_groups_division_idx on public.saeteo_groups (division_code);

-- ───────── 명단 변경 시 무효화: 바뀐 학부만 + 전체 발표 ─────────
-- 기존 statement 트리거를 행 단위로 바꿔 해당 학부의 반영만 무효화한다. 다른 학부의 반영은 유지.
-- 실제 값이 바뀔 때만(같은 값 저장은 무시). 전체 발표는 확정자 전원 기준이므로 항상 닫는다.
drop trigger saeteo_roster_changed on public.saeteo_participants;
create function public.saeteo_invalidate_division_groups()
returns trigger language plpgsql security invoker set search_path = ''
as $$
declare d text[];
begin
  d := array_remove(array[
    case when tg_op <> 'INSERT' then old.division_code end,
    case when tg_op <> 'DELETE' then new.division_code end], null);
  update public.saeteo_division_group_state
  set applied_at = null, revision = revision + 1, updated_at = now()
  where division_code = any(d);
  update public.saeteo_settings
  set group_lookup_enabled = false, group_revision = group_revision + 1, group_batch_applied_at = null
  where id = 1;
  return null;
end;
$$;
create trigger saeteo_roster_changed_ins after insert on public.saeteo_participants
  for each row execute function public.saeteo_invalidate_division_groups();
create trigger saeteo_roster_changed_del after delete on public.saeteo_participants
  for each row execute function public.saeteo_invalidate_division_groups();
create trigger saeteo_roster_changed_upd after update of application_ref, application_status, division_code
  on public.saeteo_participants for each row
  when (old.application_ref is distinct from new.application_ref
     or old.application_status is distinct from new.application_status
     or old.division_code is distinct from new.division_code)
  execute function public.saeteo_invalidate_division_groups();

-- 모든 학부 반영이 유효하고 확정자 전원이 배정되었는지(발표 가능 조건)
create function public.saeteo_groups_complete()
returns boolean language sql stable security invoker set search_path = ''
as $$
  select exists (select 1 from public.saeteo_participants where application_status = 'confirmed')
    and not exists (select 1 from public.saeteo_participants
                    where application_status = 'confirmed' and (division_code is null or group_id is null))
    and not exists (select 1 from public.saeteo_division_group_state st
                    where st.applied_at is null and exists (select 1 from public.saeteo_participants p
                      where p.division_code = st.division_code and p.application_status = 'confirmed'))
$$;

-- ───────── 조 편성 반영 (학부별 또는 전체) ─────────
-- p_division = 학부 코드: 그 학부 확정자 전원을 정확히 1번씩 포함해야 하며, 그 학부 배정만 교체.
-- p_division = null: 전체 학부 확정자 전원(기존 전체 일괄 반영과 같은 방식). 각 행의 학부는 참가자의 학부.
-- p_expected_revision: 학부별이면 그 학부 revision, 전체면 settings.group_revision. 다르면 'stale group preview'.
-- 행: {"application_ref","group_code","group_name"[,"division"]}. division이 있으면 참가자의 학부와 같아야 한다.
create function public.saeteo_apply_division_group_batch(
  p_rows jsonb, p_actor uuid, p_division text, p_expected_revision bigint
)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  n integer; scope_n integer; assigned_n integer; cur_rev bigint;
  new_div_rev bigint; new_rev bigint; complete boolean;
begin
  perform public.saeteo_require_admin(p_actor);
  if p_division is not null and not exists (select 1 from public.saeteo_divisions where code = p_division) then
    raise exception 'invalid division';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'invalid batch payload'; end if;
  n := jsonb_array_length(p_rows);
  if n < 1 or n > 2000 then raise exception 'invalid batch size'; end if;
  if exists (
    select 1 from jsonb_array_elements(p_rows) as elem(x)
    where jsonb_typeof(x) is distinct from 'object'
       or jsonb_typeof(x->'application_ref') is distinct from 'string'
       or jsonb_typeof(x->'group_code') is distinct from 'string'
       or jsonb_typeof(x->'group_name') is distinct from 'string'
       or (x ? 'division' and jsonb_typeof(x->'division') not in ('string','null'))
  ) then raise exception 'invalid row'; end if;
  if exists (
    select 1 from jsonb_to_recordset(p_rows) as x(application_ref text,group_code text,group_name text)
    where char_length(btrim(application_ref)) not between 1 and 160
       or char_length(btrim(group_code)) not between 1 and 32
       or char_length(btrim(group_name)) not between 1 and 80
       or application_ref <> btrim(application_ref)
       or group_code <> btrim(group_code)
       or group_name <> btrim(group_name)
  ) then raise exception 'invalid row field'; end if;
  if exists (
    select application_ref from jsonb_to_recordset(p_rows) as x(application_ref text)
    group by application_ref having count(*) > 1
  ) then raise exception 'duplicate application ref'; end if;

  -- 잠금 순서: roster → groups → settings → 학부 상태 (기존 함수들과 같은 순서)
  lock table public.saeteo_participants, public.saeteo_groups in share row exclusive mode;
  select group_revision into cur_rev from public.saeteo_settings where id = 1 for update;
  if p_division is not null then
    select revision into cur_rev from public.saeteo_division_group_state where division_code = p_division for update;
  else
    perform 1 from public.saeteo_division_group_state for update;
  end if;
  if p_expected_revision is null or cur_rev is distinct from p_expected_revision then
    raise exception 'stale group preview';
  end if;

  -- 전체 반영은 학부 없는 확정자가 있으면 불가(어느 학부 조인지 정할 수 없음)
  if p_division is null and exists (
    select 1 from public.saeteo_participants where application_status = 'confirmed' and division_code is null
  ) then raise exception 'invalid: confirmed participants without division'; end if;

  -- 각 행: 존재하는 참가 확정자, 범위 안의 학부, (있다면) 학부 열 일치
  if exists (
    select 1 from jsonb_array_elements(p_rows) as e(x)
    left join public.saeteo_participants p on p.application_ref = x->>'application_ref'
    where p.id is null or p.application_status <> 'confirmed' or p.division_code is null
       or (p_division is not null and p.division_code <> p_division)
       or (nullif(btrim(coalesce(x->>'division','')),'') is not null
           and public.saeteo_division_of(x->>'division') is distinct from p.division_code)
  ) then raise exception 'invalid row: participant is not a confirmed member of this division'; end if;

  select count(*) into scope_n from public.saeteo_participants
  where application_status = 'confirmed' and (p_division is null or division_code = p_division);
  if n <> scope_n then raise exception 'batch must cover every confirmed participant of the division exactly once'; end if;

  -- 같은 학부 안에서 같은 조 코드는 같은 조명
  if exists (
    select 1 from jsonb_to_recordset(p_rows) as x(application_ref text,group_code text,group_name text)
    join public.saeteo_participants p on p.application_ref = x.application_ref
    group by p.division_code, x.group_code having count(distinct x.group_name) > 1
  ) then raise exception 'inconsistent group name'; end if;

  insert into public.saeteo_groups(division_code, group_code, group_name)
  select distinct p.division_code, x.group_code, x.group_name
  from jsonb_to_recordset(p_rows) as x(application_ref text,group_code text,group_name text)
  join public.saeteo_participants p on p.application_ref = x.application_ref
  on conflict (division_code, group_code) do update set group_name = excluded.group_name;

  -- 범위(학부) 안의 기존 배정만 제거 후 재배정. 다른 학부는 그대로.
  update public.saeteo_participants set group_id = null
  where group_id is not null and (p_division is null or division_code = p_division);
  update public.saeteo_participants p set group_id = g.id
  from jsonb_to_recordset(p_rows) as x(application_ref text,group_code text,group_name text)
  join public.saeteo_participants pp on pp.application_ref = x.application_ref
  join public.saeteo_groups g on g.division_code = pp.division_code and g.group_code = x.group_code
  where p.id = pp.id and p.application_status = 'confirmed';
  get diagnostics assigned_n = row_count;
  if assigned_n <> n then raise exception 'assignment row count mismatch'; end if;

  update public.saeteo_division_group_state
  set revision = revision + 1, applied_at = now(), updated_at = now()
  where p_division is null or division_code = p_division;
  select revision into new_div_rev from public.saeteo_division_group_state where division_code = p_division;

  complete := public.saeteo_groups_complete();
  update public.saeteo_settings
  set group_lookup_enabled = false, group_revision = group_revision + 1,
      group_batch_applied_at = case when complete then now() else null end
  where id = 1 returning group_revision into new_rev;

  insert into public.saeteo_admin_audit(actor_id, action, entity_type, affected_count)
  values (p_actor, case when p_division is null then 'groups.applyBatch' else 'groups.applyDivision' end,
          'group_assignment:' || coalesce(p_division, 'ALL'), assigned_n);
  return jsonb_build_object('division', p_division, 'division_revision', new_div_rev,
                            'group_revision', new_rev, 'complete', complete, 'assigned', assigned_n);
end;
$$;

-- 기존 전체 일괄 반영: 같은 인자·반환형 유지, 이제 4개 학부 전체 반영.
create or replace function public.saeteo_apply_group_batch(p_rows jsonb, p_actor uuid, p_expected_revision bigint)
returns bigint language plpgsql security invoker set search_path = ''
as $$
begin
  if not exists (select 1 from public.saeteo_admins a where a.user_id = p_actor and a.active and a.role in ('owner','editor'))
  then raise exception 'not authorized'; end if;
  return (public.saeteo_apply_division_group_batch(p_rows, p_actor, null, p_expected_revision)->>'group_revision')::bigint;
end;
$$;

-- owner 전체 발표: 모든 학부 반영이 유효하고 확정자 전원(학부 있음)이 배정되었을 때만.
create or replace function public.saeteo_set_group_publication(p_enabled boolean, p_actor uuid, p_expected_revision bigint)
returns void language plpgsql security invoker set search_path = ''
as $$
declare s public.saeteo_settings%rowtype;
begin
  if p_enabled is null or not exists (
    select 1 from public.saeteo_admins a where a.user_id = p_actor and a.active and a.role = 'owner'
  ) then raise exception 'not authorized'; end if;
  lock table public.saeteo_participants, public.saeteo_groups in share row exclusive mode;
  select * into s from public.saeteo_settings where id = 1 for update;
  if p_expected_revision is null or s.group_revision is distinct from p_expected_revision then
    raise exception 'stale group preview';
  end if;
  if p_enabled and (s.group_batch_applied_at is null or not public.saeteo_groups_complete()) then
    raise exception 'valid complete batch required';
  end if;
  update public.saeteo_settings set group_lookup_enabled = p_enabled where id = 1;
  insert into public.saeteo_admin_audit(actor_id, action, entity_type, affected_count)
  values (p_actor, case when p_enabled then 'groups.publishAll' else 'groups.hideAll' end, 'group_assignment', 1);
end;
$$;

-- ───────── 미리보기 (쓰기 없음) ─────────
-- 학부별: 행 오류, 그 학부에서 빠진 확정자, 조별 인원, 그 학부 revision.
create function public.saeteo_admin_preview_division_group_batch(p_actor uuid, p_division text, p_rows jsonb)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$
declare n integer;
begin
  perform public.saeteo_require_admin(p_actor);
  if p_division is not null and not exists (select 1 from public.saeteo_divisions where code = p_division) then
    raise exception 'invalid division';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'invalid batch payload'; end if;
  n := jsonb_array_length(p_rows);
  if n < 1 or n > 2000 then raise exception 'invalid batch size'; end if;
  return (
    with input as (
      select ord, x,
        case when jsonb_typeof(x) = 'object' then x->>'application_ref' end ref,
        case when jsonb_typeof(x) = 'object' then x->>'group_code' end code,
        case when jsonb_typeof(x) = 'object' then x->>'group_name' end gname,
        case when jsonb_typeof(x) = 'object' then nullif(btrim(coalesce(x->>'division','')),'') end div_text
      from jsonb_array_elements(p_rows) with ordinality t(x, ord)
    ), joined as (
      select i.*, p.id pid, p.application_status st, p.division_code pdiv, d.name pdiv_name
      from input i
      left join public.saeteo_participants p on p.application_ref = i.ref
      left join public.saeteo_divisions d on d.code = p.division_code
    ), checked as (
      select j.*, array_remove(array[
        case when j.ref is null or char_length(j.ref) not between 1 and 160 or j.ref <> btrim(j.ref) then '신청 ID 형식 오류' end,
        case when j.code is null or char_length(j.code) not between 1 and 32 or j.code <> btrim(j.code) then '조 코드 오류' end,
        case when j.gname is null or char_length(j.gname) not between 1 and 80 or j.gname <> btrim(j.gname) then '조명 오류(빈 값 불가)' end,
        case when j.ref is not null and (select count(*) from input k where k.ref = j.ref) > 1 then '신청 ID 중복(한 사람이 두 번 배정됨)' end,
        case when j.ref is not null and j.pid is null then '존재하지 않는 신청 ID' end,
        case when j.pid is not null and j.st <> 'confirmed' then '참가 확정자가 아님(접수/취소)' end,
        case when j.pid is not null and j.pdiv is null then '학부 미지정 참가자(신청 명단에서 학부 지정 필요)' end,
        case when j.pid is not null and p_division is not null and j.pdiv is not null and j.pdiv <> p_division
             then '다른 학부 참가자(' || j.pdiv_name || ')' end,
        case when j.div_text is not null and j.pid is not null and public.saeteo_division_of(j.div_text) is distinct from j.pdiv
             then '학부 열이 신청 명단의 학부와 다름' end,
        case when j.code is not null and (select count(distinct k.gname) from joined k
               where k.code = j.code and k.pdiv is not distinct from j.pdiv) > 1 then '같은 조 코드에 다른 조명' end
      ], null) errs
      from joined j
    )
    select jsonb_build_object(
      'division', p_division,
      'division_revision', (select revision from public.saeteo_division_group_state where division_code = p_division),
      'group_revision', (select group_revision from public.saeteo_settings where id = 1),
      'confirmed_total', (select count(*) from public.saeteo_participants
                          where application_status = 'confirmed' and (p_division is null or division_code = p_division)),
      'confirmed_without_division', (select count(*) from public.saeteo_participants
                          where application_status = 'confirmed' and division_code is null),
      'row_count', n,
      'errors', coalesce((select jsonb_agg(jsonb_build_object('row', ord, 'errors', to_jsonb(errs)) order by ord)
                          from checked where cardinality(errs) > 0), '[]'::jsonb),
      'missing_confirmed_refs', coalesce((select jsonb_agg(p.application_ref order by p.application_ref)
         from public.saeteo_participants p where p.application_status = 'confirmed'
           and (p_division is null or p.division_code = p_division)
           and not exists (select 1 from input i where i.ref = p.application_ref)), '[]'::jsonb),
      'groups', coalesce((select jsonb_agg(jsonb_build_object('division_code', pdiv, 'group_code', code,
           'group_name', gname, 'count', c) order by pdiv, code)
         from (select pdiv, code, min(gname) gname, count(*) c from checked where cardinality(errs) = 0
               group by pdiv, code) g), '[]'::jsonb)
    )
  );
end;
$$;

-- 기존 전체 미리보기: 같은 인자·반환 키 유지, 학부 검사 포함.
create or replace function public.saeteo_admin_preview_group_batch(p_actor uuid, p_rows jsonb)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$
begin
  return public.saeteo_admin_preview_division_group_batch(p_actor, null, p_rows);
end;
$$;

-- 현황: 전체 + 학부별(확정·배정·미배정·반영 상태·조별 인원). 개인 정보 없음.
create or replace function public.saeteo_admin_group_summary(p_actor uuid)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$
begin
  perform public.saeteo_require_admin(p_actor);
  return jsonb_build_object(
    'settings', (select jsonb_build_object('group_revision', group_revision, 'group_batch_applied_at', group_batch_applied_at,
        'group_lookup_enabled', group_lookup_enabled) from public.saeteo_settings where id = 1),
    'confirmed_total', (select count(*) from public.saeteo_participants where application_status = 'confirmed'),
    'unassigned_confirmed', (select count(*) from public.saeteo_participants where application_status = 'confirmed' and group_id is null),
    'confirmed_without_division', (select count(*) from public.saeteo_participants
        where application_status = 'confirmed' and division_code is null),
    'complete', public.saeteo_groups_complete(),
    'groups', coalesce((select jsonb_agg(jsonb_build_object('division_code', g.division_code, 'group_code', g.group_code,
        'group_name', g.group_name, 'count', (select count(*) from public.saeteo_participants p where p.group_id = g.id))
        order by g.division_code, g.group_code)
      from public.saeteo_groups g where exists (select 1 from public.saeteo_participants p where p.group_id = g.id)), '[]'::jsonb),
    'divisions', (select jsonb_agg(jsonb_build_object(
        'code', d.code, 'name', d.name,
        'confirmed', (select count(*) from public.saeteo_participants p where p.division_code = d.code and p.application_status = 'confirmed'),
        'assigned', (select count(*) from public.saeteo_participants p where p.division_code = d.code and p.application_status = 'confirmed' and p.group_id is not null),
        'unassigned', (select count(*) from public.saeteo_participants p where p.division_code = d.code and p.application_status = 'confirmed' and p.group_id is null),
        'revision', st.revision, 'applied_at', st.applied_at,
        'groups', coalesce((select jsonb_agg(jsonb_build_object('group_code', g.group_code, 'group_name', g.group_name,
            'count', (select count(*) from public.saeteo_participants p where p.group_id = g.id)) order by g.group_code)
          from public.saeteo_groups g where g.division_code = d.code
            and exists (select 1 from public.saeteo_participants p where p.group_id = g.id)), '[]'::jsonb))
      order by d.sort_order)
      from public.saeteo_divisions d join public.saeteo_division_group_state st on st.division_code = d.code)
  );
end;
$$;

-- ───────── 신청 명단: 학부 ─────────
-- 행의 학부: division(코드/이름) 열이 있으면 그것, 없으면 department가 학부 이름과 같을 때. 참가 확정자는 학부 필수.
create function public.saeteo_participant_division(x jsonb)
returns text language sql stable security invoker set search_path = ''
as $$
  select case
    when nullif(btrim(coalesce(x->>'division','')),'') is not null then public.saeteo_division_of(x->>'division')
    else public.saeteo_division_of(x->>'department') end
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
  return e;
end;
$$;

-- 개별 추가/수정. 신청ID·상태·학부가 그대로면 해당 열을 UPDATE하지 않아 조 편성 반영을 유지.
-- 학부가 바뀌거나 확정이 아니게 되면 같은 UPDATE에서 조 배정 해제.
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
    perform public.saeteo_audit(p_actor, 'participants.create', 'participant', r.id, 1);
    return to_jsonb(r);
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
  perform public.saeteo_audit(p_actor, 'participants.save', 'participant', r.id, 1);
  return to_jsonb(r);
end;
$$;

-- CSV 미리보기: 학부 비교 포함. 쓰기 없음.
create or replace function public.saeteo_admin_preview_participants(p_actor uuid, p_rows jsonb)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$
declare n integer;
begin
  perform public.saeteo_require_admin(p_actor);
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'invalid import payload'; end if;
  n := jsonb_array_length(p_rows);
  if n < 1 or n > 200 then raise exception 'invalid import size (1-200 rows)'; end if;
  return (
    with input as (
      select ord, x, public.saeteo_participant_row_errors(x) errs, public.saeteo_participant_division(x) div
      from jsonb_array_elements(p_rows) with ordinality as t(x, ord)
    ), dup as (
      select x->>'application_ref' ref from input group by 1 having count(*) > 1
    ), same_person as (
      select i.ord from input i
      where cardinality(i.errs) = 0 and (
        exists (select 1 from input j where j.ord <> i.ord and cardinality(j.errs) = 0
          and public.saeteo_norm_name(j.x->>'name') = public.saeteo_norm_name(i.x->>'name')
          and j.x->>'phone_last4' = i.x->>'phone_last4')
        or exists (select 1 from public.saeteo_participants p
          where p.name = public.saeteo_norm_name(i.x->>'name') and p.phone_last4 = i.x->>'phone_last4'
            and p.application_ref <> i.x->>'application_ref'))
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
      'warning', case when exists (select 1 from same_person s where s.ord = i.ord) then '같은 이름+뒷자리 존재(동명이인 가능, 자동 병합 안 함)' end
    ) order by i.ord), '[]'::jsonb)
    from input i
    left join dup d on d.ref = i.x->>'application_ref'
    left join public.saeteo_participants p on p.application_ref = i.x->>'application_ref' and cardinality(i.errs) = 0
  );
end;
$$;

-- CSV 등록: 전체 재검증 + 미리보기 row_version 일치(아니면 전체 롤백). 학부 변경 시 조 배정 해제.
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

-- ───────── 권한: 새 테이블·함수는 서버(service_role) 전용 ─────────
alter table public.saeteo_divisions enable row level security;
alter table public.saeteo_division_group_state enable row level security;
revoke all on table public.saeteo_divisions, public.saeteo_division_group_state from public, anon, authenticated, service_role;
grant select on table public.saeteo_divisions to service_role;
grant select, insert, update on table public.saeteo_division_group_state to service_role;

do $$
declare f text;
begin
  foreach f in array array[
    'public.saeteo_division_of(text)',
    'public.saeteo_invalidate_division_groups()',
    'public.saeteo_groups_complete()',
    'public.saeteo_apply_division_group_batch(jsonb,uuid,text,bigint)',
    'public.saeteo_admin_preview_division_group_batch(uuid,text,jsonb)',
    'public.saeteo_participant_division(jsonb)',
    -- create or replace는 기존 권한을 유지하지만 명시적으로 다시 확인
    'public.saeteo_apply_group_batch(jsonb,uuid,bigint)',
    'public.saeteo_set_group_publication(boolean,uuid,bigint)',
    'public.saeteo_admin_preview_group_batch(uuid,jsonb)',
    'public.saeteo_admin_group_summary(uuid)',
    'public.saeteo_participant_row_errors(jsonb)',
    'public.saeteo_admin_save_participant(uuid,uuid,bigint,jsonb)',
    'public.saeteo_admin_preview_participants(uuid,jsonb)',
    'public.saeteo_admin_import_participants(uuid,jsonb)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;

commit;
