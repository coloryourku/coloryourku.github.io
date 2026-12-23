-- ColorYourKU v3 | 2027 보건과학대학 새내기새로배움터
-- GitHub Pages: coloryourku.github.io (전용 조직명이 사용 가능할 때)
-- v3: v2 요구사항 유지 + 최소 조회 RPC, 낙관적 동시성 row_version, 발표 상태 제약, 명단 정규화.
-- 신규 Git 저장소의 최초 migration으로 사용. 사전 local DB/pgTAP 검증 후 배포.
-- v1/v2 SQL을 아직 실행하지 않은 신규 프로젝트 전용. 이미 실행했다면 기존 migration을 수정하지 말고 별도 추가 migration 작성.
-- Supabase/PostgreSQL 최초 설치 migration (기존 DB에 덮어쓰기 금지)
-- saeteo-admin-implementation.md와 함께 사용. 실제 참가자 개인정보는 포함하지 않음.
-- 테스트 프로젝트에서 먼저 실행하고 RLS/권한/함수 테스트 후 운영 적용.
-- Supabase의 auth.users, anon, authenticated, service_role 역할을 전제로 함.
-- 관리자도 브라우저에서 개인 데이터 테이블을 직접 읽거나 쓰지 않음.
-- 모든 관리자 작업은 인증·권한·MFA 확인을 수행하는 서버 Edge Function을 통과함.
begin;

create table public.saeteo_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 80),
  role text not null check (role in ('owner','editor')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.saeteo_settings (
  id smallint primary key default 1 check (id = 1),
  registration_lookup_enabled boolean not null default false,
  group_lookup_enabled boolean not null default false,
  qna_submission_enabled boolean not null default false,
  group_revision bigint not null default 0 check (group_revision >= 0),
  group_batch_applied_at timestamptz,
  updated_at timestamptz not null default now(),
  check (not group_lookup_enabled or group_batch_applied_at is not null)
);

create table public.saeteo_notices (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 150),
  body text not null check (char_length(btrim(body)) between 1 and 10000),
  home_summary text check (home_summary is null or char_length(btrim(home_summary)) between 1 and 240),
  show_home boolean not null default false,
  pinned boolean not null default false,
  is_published boolean not null default false,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  row_version bigint not null default 0 check (row_version >= 0),
  updated_at timestamptz not null default now(),
  check (not is_published or published_at is not null),
  check (not show_home or home_summary is not null)
);

-- FAQ와 공개 Q&A는 답변 담당자가 공개용으로 별도 작성한 텍스트만 수록.
-- 비공개 문의의 원문/식별자/조회 코드를 이 테이블에 넣지 않음.
create table public.saeteo_public_qa (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('faq','qna')),
  category text not null default '기타' check (char_length(btrim(category)) between 1 and 40),
  question text not null check (char_length(btrim(question)) between 1 and 300),
  answer text not null check (char_length(btrim(answer)) between 1 and 10000),
  sort_order integer not null default 0,
  is_published boolean not null default false,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  row_version bigint not null default 0 check (row_version >= 0),
  updated_at timestamptz not null default now(),
  check (not is_published or published_at is not null)
);

-- 조 정보: 직접 공개하지 않음. 이름+뒷자리 단일 일치 시 발표된 조명만 응답.
create table public.saeteo_groups (
  id uuid primary key default gen_random_uuid(),
  group_code text not null unique check (char_length(btrim(group_code)) between 1 and 32),
  group_name text not null check (char_length(btrim(group_name)) between 1 and 80),
  meeting_info text check (meeting_info is null or char_length(meeting_info) <= 1000),
  guidance text check (guidance is null or char_length(guidance) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- application_ref = 신청 폼의 안정적인 원본 식별자. 이름/뒷자리로 자동 중복 병합 금지.
-- 개인정보 최소수집: 전체 전화번호, 학번, 주소, 생년월일 등은 이 기본 스키마에 저장하지 않음.
-- 참가자 개인 조회코드는 사용하지 않음. name + phone_last4 조합 일치가 2건 이상이면 조회 실패.
-- 이 조합은 강한 본인 인증이 아니므로 공개 API는 신청 상태 또는 조명만 반환하고 CAPTCHA/요청 제한 필수.
create table public.saeteo_participants (
  id uuid primary key default gen_random_uuid(),
  application_ref text not null unique check (char_length(btrim(application_ref)) between 1 and 160 and application_ref=btrim(application_ref)),
  name text not null check (char_length(btrim(name)) between 1 and 40 and name=btrim(name) and name=normalize(name,NFC)),
  phone_last4 text not null check (phone_last4 ~ '^[0-9]{4}$'),
  department text not null check (char_length(btrim(department)) between 1 and 100),
  application_status text not null default 'pending'
    check (application_status in ('pending','confirmed','cancelled')),
  group_id uuid references public.saeteo_groups(id) on delete set null,
  created_at timestamptz not null default now(),
  row_version bigint not null default 0 check (row_version >= 0),
  updated_at timestamptz not null default now(),
  check (application_status='confirmed' or group_id is null)
);

-- 익명 비공개 문의: 이메일/전화번호를 요구하지 않고 접수코드로만 답변 확인.
-- 공개여부는 private 원문을 바꾸는 것이 아니라 별도 public_qa 게시물을 연동.
create table public.saeteo_qna_private (
  id uuid primary key default gen_random_uuid(),
  ticket_hash text not null unique check (ticket_hash ~ '^[0-9a-f]{64}$'),
  category text not null default '기타' check (char_length(btrim(category)) between 1 and 40),
  question text not null check (char_length(btrim(question)) between 1 and 3000),
  status text not null default 'pending' check (status in ('pending','answered','closed')),
  answer text check (answer is null or char_length(btrim(answer)) between 1 and 10000),
  answered_at timestamptz,
  answered_by uuid references public.saeteo_admins(user_id) on delete set null,
  public_item_id uuid unique references public.saeteo_public_qa(id) on delete set null,
  created_at timestamptz not null default now(),
  row_version bigint not null default 0 check (row_version >= 0),
  updated_at timestamptz not null default now(),
  check ((answer is null) = (answered_at is null)),
  check (status <> 'answered' or answer is not null)
);

-- 운영진 변경 이력: 개인정보, 비밀코드, 문의 본문, 비밀번호, 인증 토큰을 기록하지 않음.
-- 관리자 mutation과 audit insert를 같은 DB transaction에서 처리할 것.
create table public.saeteo_admin_audit (
  id bigint generated always as identity primary key,
  actor_id uuid references public.saeteo_admins(user_id) on delete set null,
  action text not null check (char_length(action) between 1 and 80),
  entity_type text not null check (char_length(entity_type) between 1 and 80),
  entity_id uuid,
  affected_count integer not null default 1 check (affected_count >= 0),
  created_at timestamptz not null default now()
);

-- rate limit 전용. bucket_hash는 서버에서 생성한 HMAC(신뢰할 수 있는 IP/정규화 조회 입력/문의 접수코드 등).
-- 원본 IP, 참가자 정보, 문의 접수코드 미저장. 운영 시 만료 bucket 주기적 정리.
create table public.saeteo_rate_limits (
  scope text not null check (char_length(scope) between 1 and 60),
  bucket_hash text not null check (bucket_hash ~ '^[0-9a-f]{64}$'),
  window_start timestamptz not null,
  hits integer not null check (hits > 0),
  expires_at timestamptz not null,
  primary key (scope,bucket_hash,window_start)
);

create index saeteo_notices_public_idx on public.saeteo_notices (is_published,pinned desc,published_at desc);
create index saeteo_public_qa_list_idx on public.saeteo_public_qa (kind,is_published,sort_order,published_at desc);
create index saeteo_participants_group_idx on public.saeteo_participants (group_id);
create index saeteo_participants_name_idx on public.saeteo_participants (name,phone_last4);
create index saeteo_participants_status_idx on public.saeteo_participants (application_status);
create index saeteo_qna_queue_idx on public.saeteo_qna_private (status,created_at desc);
create index saeteo_audit_time_idx on public.saeteo_admin_audit (created_at desc);
create index saeteo_rate_limits_expiry_idx on public.saeteo_rate_limits (expires_at);

create function public.saeteo_touch_updated_at()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;
revoke all on function public.saeteo_touch_updated_at() from public, anon, authenticated;
grant execute on function public.saeteo_touch_updated_at() to service_role;

-- 관리자 변경 시각 갱신. 로그와 rate limit은 적용 대상 아님.
do $$
declare t text;
begin
  foreach t in array array[
    'saeteo_admins','saeteo_settings','saeteo_notices','saeteo_public_qa',
    'saeteo_groups','saeteo_participants','saeteo_qna_private'
  ]
  loop
    execute format(
      'create trigger saeteo_touch before update on public.%I for each row execute function public.saeteo_touch_updated_at()', t
    );
  end loop;
end;
$$;

-- 낙관적 동시성: 관리자 수정 API는 WHERE id=? AND row_version=?로 조건부 수정,
-- 수정 0행이면 HTTP 409/재조회. 브라우저가 row_version을 변경값으로 전달하지 않음.
-- 조 배정 등 모든 UPDATE는 참가자 row_version도 증가시킴.
create function public.saeteo_bump_row_version()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  new.row_version := old.row_version + 1;
  return new;
end;
$$;
revoke all on function public.saeteo_bump_row_version() from public, anon, authenticated;
grant execute on function public.saeteo_bump_row_version() to service_role;

do $$
declare t text;
begin
  foreach t in array array['saeteo_participants','saeteo_notices','saeteo_public_qa','saeteo_qna_private']
  loop
    execute format('create trigger saeteo_bump_version before update on public.%I for each row execute function public.saeteo_bump_row_version()', t);
  end loop;
end;
$$;

-- 서버 전용 최소 조회 RPC. Edge가 CAPTCHA와 제한 검증을 완료한 경우에만 호출.
-- anon/authenticated 직접 실행/개인정보 테이블 직접 조회는 불가.
-- 단 한 번의 SQL statement snapshot으로 토글/중복/배정 및 응답을 평가.
-- 이름+뒷자리는 약한 본인확인이므로 이름/학과/원본 ID/연락처/타인 자료 반환 금지.
create function public.saeteo_lookup_participant(p_mode text,p_name text,p_phone text)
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
    select p.application_status,g.group_name
    from public.saeteo_participants p
    cross join valid_input
    cross join lookup_config c
    left join public.saeteo_groups g on g.id=p.group_id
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
      then jsonb_build_object('ok',true,'items',jsonb_build_array(jsonb_build_array('조',(select group_name from matches))))
    else jsonb_build_object('ok',false,'error','조회할 수 없습니다. 입력 정보를 확인하거나 운영진에게 문의해 주세요.')
  end;
$$;
revoke all on function public.saeteo_lookup_participant(text,text,text) from public, anon, authenticated;
grant execute on function public.saeteo_lookup_participant(text,text,text) to service_role;

-- Backend 전용 원자적 fixed-window 제한. 호출자는 검증된 서버뿐이며,
-- 요청자가 제한 횟수나 bucket을 직접 정하지 못하도록 Edge Function에서 고정.
create function public.saeteo_take_rate_limit(
  p_scope text, p_bucket_hash text, p_limit integer, p_window_seconds integer
)
returns boolean language plpgsql security invoker set search_path = ''
as $$
declare
  w timestamptz;
  n integer;
begin
  if p_scope is null or char_length(p_scope) not between 1 and 60
    or p_bucket_hash is null or p_bucket_hash !~ '^[0-9a-f]{64}$'
    or p_limit is null or p_limit not between 1 and 10000
    or p_window_seconds is null or p_window_seconds not between 60 and 86400
  then raise exception 'invalid rate limit configuration'; end if;

  w := pg_catalog.to_timestamp(
    pg_catalog.floor(extract(epoch from pg_catalog.clock_timestamp()) / p_window_seconds) * p_window_seconds
  );
  insert into public.saeteo_rate_limits as r (scope,bucket_hash,window_start,hits,expires_at)
  values (p_scope,p_bucket_hash,w,1,w + pg_catalog.make_interval(secs => p_window_seconds))
  on conflict (scope,bucket_hash,window_start)
  do update set hits = least(r.hits + 1,10001)
  returning hits into n;
  return n <= p_limit;
end;
$$;
revoke all on function public.saeteo_take_rate_limit(text,text,integer,integer) from public, anon, authenticated;
grant execute on function public.saeteo_take_rate_limit(text,text,integer,integer) to service_role;

-- 참가자 명단의 식별자/신청 상태/행 자체가 바뀌면 이전 전체 조 편성 스냅샷은 무효화.
-- 조 배정 함수는 group_id만 수정하므로 이 트리거를 실행하지 않음.
-- 명단 수정을 한 번이라도 하면 다음 전체 일괄 반영·재발표 필요. 단순 이름/뒷자리/학과 수정은 제외.
create function public.saeteo_invalidate_group_batch()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  update public.saeteo_settings
  set group_lookup_enabled = false,
      group_revision = group_revision + 1,
      group_batch_applied_at = null
  where id = 1;
  return null;
end;
$$;
revoke all on function public.saeteo_invalidate_group_batch() from public, anon, authenticated;
grant execute on function public.saeteo_invalidate_group_batch() to service_role;

create trigger saeteo_roster_changed
after insert or delete or update of application_ref, application_status
on public.saeteo_participants
for each statement execute function public.saeteo_invalidate_group_batch();

-- 서버 전용: 조 편성 CSV의 전체 참가 확정자 배정 스냅샷(한 개의 JSON 배열)을
-- 검증한 뒤 단일 트랜잭션에서 반영. 일부 행만 반영하거나 이전 조를 남기지 않음.
-- 입력 예: [{"application_ref":"DEMO-001","group_code":"G01","group_name":"1조"}]
-- actor 및 revision은 서버에서만 부여/검증. 브라우저의 actor 주장 신뢰 금지.
create function public.saeteo_apply_group_batch(
  p_rows jsonb, p_actor uuid, p_expected_revision bigint
)
returns bigint language plpgsql security invoker set search_path = ''
as $$
declare
  n integer;
  confirmed_n integer;
  cur_revision bigint;
  new_revision bigint;
  assigned_n integer;
begin
  if not exists (
    select 1 from public.saeteo_admins a where a.user_id=p_actor and a.active
      and a.role in ('owner','editor')
  ) then raise exception 'not authorized'; end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'invalid batch payload';
  end if;
  n := jsonb_array_length(p_rows);
  if n < 1 or n > 2000 then raise exception 'invalid batch size'; end if;
  if exists (
    select 1 from jsonb_array_elements(p_rows) as elem(x)
    where jsonb_typeof(x) is distinct from 'object'
       or jsonb_typeof(x->'application_ref') is distinct from 'string'
       or jsonb_typeof(x->'group_code') is distinct from 'string'
       or jsonb_typeof(x->'group_name') is distinct from 'string'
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
    select application_ref from jsonb_to_recordset(p_rows)
      as x(application_ref text, group_code text, group_name text)
    group by application_ref having count(*) > 1
  ) then raise exception 'duplicate application ref'; end if;
  if exists (
    select group_code from jsonb_to_recordset(p_rows)
      as x(application_ref text, group_code text, group_name text)
    group by group_code having count(distinct group_name) > 1
  ) then raise exception 'inconsistent group name'; end if;

  -- 같은 잠금 순서: roster → groups → settings. 서버의 roster 변경/발표 RPC도 이 순서 사용.
  lock table public.saeteo_participants, public.saeteo_groups in share row exclusive mode;
  select group_revision into cur_revision
  from public.saeteo_settings where id=1 for update;
  if p_expected_revision is null or cur_revision is distinct from p_expected_revision then
    raise exception 'stale group preview';
  end if;
  select count(*) into confirmed_n from public.saeteo_participants where application_status='confirmed';
  if n <> confirmed_n or exists (
    select 1 from jsonb_to_recordset(p_rows) as x(application_ref text,group_code text,group_name text)
    left join public.saeteo_participants p on p.application_ref=x.application_ref
    where p.id is null or p.application_status <> 'confirmed'
  ) then raise exception 'batch must cover every confirmed participant exactly once'; end if;

  insert into public.saeteo_groups(group_code,group_name)
  select distinct group_code,group_name from jsonb_to_recordset(p_rows)
    as x(application_ref text,group_code text,group_name text)
  on conflict(group_code) do update set group_name=excluded.group_name;

  -- 오래된 배정을 전부 제거(취소 및 미확정 포함), 이어 확정자 전원 재배정.
  update public.saeteo_participants set group_id=null where group_id is not null;
  update public.saeteo_participants p set group_id=g.id
  from jsonb_to_recordset(p_rows) as x(application_ref text,group_code text,group_name text)
  join public.saeteo_groups g on g.group_code=x.group_code
  where p.application_ref=x.application_ref and p.application_status='confirmed';
  get diagnostics assigned_n = row_count;
  if assigned_n <> n then raise exception 'assignment row count mismatch'; end if;

  update public.saeteo_settings
  set group_lookup_enabled=false, group_revision=group_revision+1, group_batch_applied_at=now()
  where id=1 returning group_revision into new_revision;
  insert into public.saeteo_admin_audit(actor_id,action,entity_type,affected_count)
  values(p_actor,'groups.applyBatch','group_assignment',assigned_n);
  return new_revision;
end;
$$;
revoke all on function public.saeteo_apply_group_batch(jsonb,uuid,bigint) from public, anon, authenticated;
grant execute on function public.saeteo_apply_group_batch(jsonb,uuid,bigint) to service_role;

-- 관리자(owner) 일괄 발표/마감. 전체 업로드와 발표는 별도 작업.
-- 참가 확정자 전원이 배정되고 최신 batch가 유효해야만 발표.
create function public.saeteo_set_group_publication(p_enabled boolean,p_actor uuid,p_expected_revision bigint)
returns void language plpgsql security invoker set search_path = ''
as $$
declare
  s public.saeteo_settings%rowtype;
begin
  if p_enabled is null or not exists (
    select 1 from public.saeteo_admins a where a.user_id=p_actor and a.active and a.role='owner'
  ) then raise exception 'not authorized'; end if;
  lock table public.saeteo_participants, public.saeteo_groups in share row exclusive mode;
  select * into s from public.saeteo_settings where id=1 for update;
  if p_expected_revision is null or s.group_revision is distinct from p_expected_revision then
    raise exception 'stale group preview';
  end if;
  if p_enabled and (
    s.group_batch_applied_at is null
    or not exists(select 1 from public.saeteo_participants where application_status='confirmed')
    or exists(select 1 from public.saeteo_participants where application_status='confirmed' and group_id is null)
  ) then raise exception 'valid complete batch required'; end if;
  update public.saeteo_settings set group_lookup_enabled=p_enabled where id=1;
  insert into public.saeteo_admin_audit(actor_id,action,entity_type,affected_count)
  values(p_actor,case when p_enabled then 'groups.publishAll' else 'groups.hideAll' end,'group_assignment',1);
end;
$$;
revoke all on function public.saeteo_set_group_publication(boolean,uuid,bigint) from public, anon, authenticated;
grant execute on function public.saeteo_set_group_publication(boolean,uuid,bigint) to service_role;

-- 모든 테이블 RLS 활성화 + 기존 Supabase 기본 grants를 명시적으로 제거.
-- 본 스키마에서는 공개 콘텐츠 SELECT 외에는 anon/authenticated에 아무 테이블 권한도 주지 않음.
do $$
declare t text;
begin
  foreach t in array array[
    'saeteo_admins','saeteo_settings','saeteo_notices','saeteo_public_qa',
    'saeteo_groups','saeteo_participants','saeteo_qna_private','saeteo_admin_audit','saeteo_rate_limits'
  ]
  loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role',t);
    execute format('grant select, insert, update, delete on table public.%I to service_role',t);
  end loop;
end;
$$;

revoke all on sequence public.saeteo_admin_audit_id_seq from public, anon, authenticated, service_role;
grant usage, select on sequence public.saeteo_admin_audit_id_seq to service_role;
-- 정상 앱 서버도 감사 로그를 수정/삭제하지 않음; 정책에 따른 파기는 DB 소유자가 별도 수행.
revoke update, delete on public.saeteo_admin_audit from service_role;

-- 공개 홈페이지가 필요한 공개/발행된 데이터만 읽을 수 있음.
-- 설정의 조 편성 revision/작업시각도 공개 메타데이터이며 개인 정보는 아님.
-- 세 테이블의 컬럼은 모두 공개용 메타데이터 또는 공개 텍스트로 설계되었음.
grant select on public.saeteo_settings, public.saeteo_notices, public.saeteo_public_qa to anon, authenticated;
create policy saeteo_settings_read on public.saeteo_settings
  for select to anon, authenticated using (id = 1);
create policy saeteo_notices_read on public.saeteo_notices
  for select to anon, authenticated using (is_published and published_at <= now());
create policy saeteo_public_qa_read on public.saeteo_public_qa
  for select to anon, authenticated using (is_published and published_at <= now());

-- 홈페이지의 기존 정적 내용만 초기 이관. 운영진 설정으로 조회 오픈하기 전에는 모두 OFF.
insert into public.saeteo_settings (id) values (1);

insert into public.saeteo_notices
  (title,body,home_summary,show_home,pinned,is_published,published_at)
values
  ('세부 일정 및 준비물 안내','세부 일정과 준비물은 확정되는 대로 안내합니다.',
   '세부 일정과 준비물은 확정되는 대로 안내합니다.',true,true,true,now()),
  ('2027 새내기새로배움터 행사 안내',
   '2027 새내기새로배움터는 2027년 2월 18일부터 20일까지 엘리시안 강촌에서 진행합니다.',
   null,false,false,true,now());

insert into public.saeteo_public_qa
  (kind,category,question,answer,sort_order,is_published,published_at)
values
  ('faq','일정','행사는 언제 진행되나요?',
   '2027년 2월 18일 목요일부터 20일 토요일까지 진행합니다.',10,true,now()),
  ('faq','준비물','준비물은 무엇인가요?',
   '준비물 목록은 확정되는 대로 안내합니다.',20,true,now()),
  ('faq','신청','신청이 잘 되었는지 어떻게 확인하나요?',
   '신청 정보 조회 기능이 열리면 신청할 때 입력한 이름과 전화번호 뒷자리 4개로 확인할 수 있습니다.',30,true,now());

commit;

-- 최초 owner 등록은 migration에 개인 정보를 넣지 말고 승인된 환경에서 Auth UUID 검증 후 별도 운영 절차로 1회 실행:
-- insert into public.saeteo_admins(user_id,display_name,role)
-- values ('<실제 Auth 사용자 UUID>', '<운영진 이름>', 'owner');
-- 운영진 추가·권한변경은 owner 인증 후에만. 마지막 활성 owner를 비활성화하지 않도록 서버 검증.
-- 만료된 rate limit 데이터 청소 예시 (DB 소유자가 스케줄 설정):
-- delete from public.saeteo_rate_limits where expires_at < now() - interval '1 day';
-- 참가자·문의 개인정보 파기 기한은 행사 담당자가 정하고 백업 보존 정책까지 확인할 것.
