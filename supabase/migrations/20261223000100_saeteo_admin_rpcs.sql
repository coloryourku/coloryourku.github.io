-- ColorYourKU v3 추가 migration: 관리자/공개 Edge Function 전용 RPC.
-- 최초 migration(20261223000000_saeteo_admin.sql, SQL v3 원문)은 수정하지 않는다.
-- 모든 함수: security invoker, search_path='', PUBLIC/anon/authenticated 실행권한 회수, service_role 전용.
-- 관리자 mutation과 감사로그는 같은 함수(=같은 transaction) 안에서 처리한다.
-- 오류 메시지 접두사는 Edge Function이 HTTP 상태로 변환한다:
--   'not authorized'(403) / 'conflict'(409) / 'not found'(404) / 'invalid'(400) / 'last owner'(409) / 'stale group preview'(409)
-- 개인정보, 문의 원문, 접수번호 해시는 audit에 기록하지 않는다.
begin;

-- 활성 관리자와 역할 확인. 모든 관리자 RPC가 먼저 호출한다.
create function public.saeteo_require_admin(p_actor uuid, p_owner_only boolean default false)
returns text language plpgsql stable security invoker set search_path = ''
as $$
declare r text;
begin
  select a.role into r from public.saeteo_admins a
  where a.user_id = p_actor and a.active and a.role in ('owner','editor');
  if r is null or (p_owner_only and r <> 'owner') then
    raise exception 'not authorized';
  end if;
  return r;
end;
$$;

create function public.saeteo_audit(p_actor uuid, p_action text, p_entity text, p_entity_id uuid, p_count integer default 1)
returns void language sql security invoker set search_path = ''
as $$
  insert into public.saeteo_admin_audit(actor_id,action,entity_type,entity_id,affected_count)
  values (p_actor,p_action,p_entity,p_entity_id,coalesce(p_count,1));
$$;

-- 이름 정규화: DB 제약(trim + NFC)과 같은 규칙. 공개 조회 함수와 동일.
create function public.saeteo_norm_name(p text)
returns text language sql immutable security invoker set search_path = ''
as $$ select normalize(btrim(p),NFC) $$;

-- ───────── 대시보드/설정 ─────────
create function public.saeteo_admin_dashboard(p_actor uuid)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$
declare role text;
begin
  role := public.saeteo_require_admin(p_actor);
  return jsonb_build_object(
    'role', role,
    'pending', (select count(*) from public.saeteo_participants where application_status='pending'),
    'confirmed', (select count(*) from public.saeteo_participants where application_status='confirmed'),
    'cancelled', (select count(*) from public.saeteo_participants where application_status='cancelled'),
    'unassigned_confirmed', (select count(*) from public.saeteo_participants where application_status='confirmed' and group_id is null),
    'questions_pending', (select count(*) from public.saeteo_qna_private where status='pending'),
    'settings', (select to_jsonb(s) from public.saeteo_settings s where id=1)
  );
end;
$$;

-- owner 전용: 신청 조회/질문 접수만. 조 공개 토글은 saeteo_set_group_publication만 사용.
create function public.saeteo_admin_update_settings(p_actor uuid, p_registration_lookup boolean, p_qna_submission boolean)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare s public.saeteo_settings%rowtype;
begin
  perform public.saeteo_require_admin(p_actor, true);
  if p_registration_lookup is null or p_qna_submission is null then raise exception 'invalid settings'; end if;
  update public.saeteo_settings
  set registration_lookup_enabled = p_registration_lookup, qna_submission_enabled = p_qna_submission
  where id = 1 returning * into s;
  perform public.saeteo_audit(p_actor,'settings.update','settings',null,1);
  return to_jsonb(s);
end;
$$;

-- ───────── 공지 / FAQ·공개 Q&A ─────────
-- p_expected_version is null → 신규(브라우저가 만든 UUID; 중복 클릭 시 unique 충돌 → conflict).
-- 그 외 → id + row_version 조건부 수정. 0행이면 conflict.
create function public.saeteo_admin_save_notice(p_actor uuid, p_id uuid, p_expected_version bigint, p_data jsonb)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  r public.saeteo_notices%rowtype;
  v_pub boolean := coalesce((p_data->>'is_published')::boolean,false);
  v_at timestamptz := nullif(p_data->>'published_at','')::timestamptz;
  v_summary text := nullif(btrim(coalesce(p_data->>'home_summary','')),'');
begin
  perform public.saeteo_require_admin(p_actor);
  if p_id is null or p_data is null or jsonb_typeof(p_data) <> 'object' then raise exception 'invalid notice'; end if;
  if v_pub and v_at is null then v_at := now(); end if;
  if not v_pub then v_at := null; end if;
  if p_expected_version is null then
    begin
      insert into public.saeteo_notices(id,title,body,home_summary,show_home,pinned,is_published,published_at)
      values (p_id, btrim(p_data->>'title'), btrim(p_data->>'body'), v_summary,
              coalesce((p_data->>'show_home')::boolean,false), coalesce((p_data->>'pinned')::boolean,false), v_pub, v_at)
      returning * into r;
    exception when unique_violation then raise exception 'conflict: already exists';
    end;
    perform public.saeteo_audit(p_actor,'notices.create','notice',r.id,1);
  else
    update public.saeteo_notices set
      title = btrim(p_data->>'title'), body = btrim(p_data->>'body'), home_summary = v_summary,
      show_home = coalesce((p_data->>'show_home')::boolean,false), pinned = coalesce((p_data->>'pinned')::boolean,false),
      is_published = v_pub, published_at = v_at
    where id = p_id and row_version = p_expected_version
    returning * into r;
    if r.id is null then raise exception 'conflict: notice changed'; end if;
    perform public.saeteo_audit(p_actor,'notices.save','notice',r.id,1);
  end if;
  return to_jsonb(r);
end;
$$;

create function public.saeteo_admin_save_public_qa(p_actor uuid, p_id uuid, p_expected_version bigint, p_data jsonb)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  r public.saeteo_public_qa%rowtype;
  v_pub boolean := coalesce((p_data->>'is_published')::boolean,false);
  v_at timestamptz := nullif(p_data->>'published_at','')::timestamptz;
begin
  perform public.saeteo_require_admin(p_actor);
  if p_id is null or p_data is null or jsonb_typeof(p_data) <> 'object' then raise exception 'invalid public qa'; end if;
  if v_pub and v_at is null then v_at := now(); end if;
  if not v_pub then v_at := null; end if;
  if p_expected_version is null then
    begin
      insert into public.saeteo_public_qa(id,kind,category,question,answer,sort_order,is_published,published_at)
      values (p_id, p_data->>'kind', coalesce(nullif(btrim(p_data->>'category'),''),'기타'), btrim(p_data->>'question'),
              btrim(p_data->>'answer'), coalesce((p_data->>'sort_order')::integer,0), v_pub, v_at)
      returning * into r;
    exception when unique_violation then raise exception 'conflict: already exists';
    end;
    perform public.saeteo_audit(p_actor,'publicQa.create','public_qa',r.id,1);
  else
    update public.saeteo_public_qa set
      kind = p_data->>'kind', category = coalesce(nullif(btrim(p_data->>'category'),''),'기타'),
      question = btrim(p_data->>'question'), answer = btrim(p_data->>'answer'),
      sort_order = coalesce((p_data->>'sort_order')::integer,0), is_published = v_pub, published_at = v_at
    where id = p_id and row_version = p_expected_version
    returning * into r;
    if r.id is null then raise exception 'conflict: public qa changed'; end if;
    perform public.saeteo_audit(p_actor,'publicQa.save','public_qa',r.id,1);
  end if;
  return to_jsonb(r);
end;
$$;

-- 발행/발행 해제(예약 발행 = 미래 published_at). p_kind: notice | public_qa
create function public.saeteo_admin_set_published(p_actor uuid, p_kind text, p_id uuid, p_expected_version bigint,
  p_published boolean, p_published_at timestamptz default null)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare res jsonb; v_at timestamptz;
begin
  perform public.saeteo_require_admin(p_actor);
  if p_id is null or p_expected_version is null or p_published is null then raise exception 'invalid publish request'; end if;
  v_at := case when p_published then coalesce(p_published_at, now()) else null end;
  if p_kind = 'notice' then
    update public.saeteo_notices set is_published = p_published, published_at = v_at
    where id = p_id and row_version = p_expected_version returning to_jsonb(saeteo_notices.*) into res;
  elsif p_kind = 'public_qa' then
    update public.saeteo_public_qa set is_published = p_published, published_at = v_at
    where id = p_id and row_version = p_expected_version returning to_jsonb(saeteo_public_qa.*) into res;
  else raise exception 'invalid kind'; end if;
  if res is null then raise exception 'conflict: content changed'; end if;
  perform public.saeteo_audit(p_actor, case p_kind when 'notice' then 'notices.' else 'publicQa.' end
    || case when p_published then 'publish' else 'unpublish' end, p_kind, p_id, 1);
  return res;
end;
$$;

create function public.saeteo_admin_delete_content(p_actor uuid, p_kind text, p_id uuid, p_expected_version bigint)
returns void language plpgsql security invoker set search_path = ''
as $$
declare n integer;
begin
  perform public.saeteo_require_admin(p_actor);
  if p_id is null or p_expected_version is null then raise exception 'invalid delete request'; end if;
  if p_kind = 'notice' then
    delete from public.saeteo_notices where id = p_id and row_version = p_expected_version;
  elsif p_kind = 'public_qa' then
    delete from public.saeteo_public_qa where id = p_id and row_version = p_expected_version;
  else raise exception 'invalid kind'; end if;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'conflict: content changed or deleted'; end if;
  perform public.saeteo_audit(p_actor, case p_kind when 'notice' then 'notices.delete' else 'publicQa.delete' end, p_kind, p_id, 1);
end;
$$;

-- ───────── 익명 비공개 문의 ─────────
-- 공개 Edge(qna-submit)가 CAPTCHA/요청 제한 후 호출. 토글 확인과 insert를 한 statement로.
create function public.saeteo_submit_question(p_ticket_hash text, p_category text, p_question text)
returns boolean language plpgsql security invoker set search_path = ''
as $$
declare n integer;
begin
  if p_ticket_hash !~ '^[0-9a-f]{64}$' or p_category is null or p_question is null
     or char_length(btrim(p_question)) not between 1 and 3000
     or char_length(btrim(p_category)) not between 1 and 40 then
    raise exception 'invalid question';
  end if;
  insert into public.saeteo_qna_private(ticket_hash,category,question)
  select p_ticket_hash, btrim(p_category), btrim(p_question)
  from public.saeteo_settings where id = 1 and qna_submission_enabled;
  get diagnostics n = row_count;
  return n = 1;
end;
$$;

-- 접수번호 해시 단건 조회. 마감 후에도 확인 가능(토글 무관). 본인 질문/답변/상태만.
create function public.saeteo_question_result(p_ticket_hash text)
returns jsonb language sql stable security invoker set search_path = ''
as $$
  select coalesce(
    (select jsonb_build_object('ok',true,'status',q.status,'category',q.category,'question',q.question,
       'answer',q.answer,'answered_at',q.answered_at)
     from public.saeteo_qna_private q where q.ticket_hash = p_ticket_hash and p_ticket_hash ~ '^[0-9a-f]{64}$'),
    jsonb_build_object('ok',false,'error','확인할 수 없습니다. 접수번호를 확인해 주세요.'));
$$;

create function public.saeteo_admin_answer_question(p_actor uuid, p_id uuid, p_expected_version bigint, p_answer text)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare r public.saeteo_qna_private%rowtype;
begin
  perform public.saeteo_require_admin(p_actor);
  if p_id is null or p_expected_version is null or p_answer is null or char_length(btrim(p_answer)) not between 1 and 10000 then
    raise exception 'invalid answer';
  end if;
  update public.saeteo_qna_private set answer = btrim(p_answer), answered_at = now(), answered_by = p_actor, status = 'answered'
  where id = p_id and row_version = p_expected_version returning * into r;
  if r.id is null then raise exception 'conflict: question changed'; end if;
  perform public.saeteo_audit(p_actor,'questions.answer','question',r.id,1);
  return to_jsonb(r) - 'ticket_hash';
end;
$$;

create function public.saeteo_admin_close_question(p_actor uuid, p_id uuid, p_expected_version bigint)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare r public.saeteo_qna_private%rowtype;
begin
  perform public.saeteo_require_admin(p_actor);
  update public.saeteo_qna_private set status = 'closed'
  where id = p_id and row_version = p_expected_version returning * into r;
  if r.id is null then raise exception 'conflict: question changed'; end if;
  perform public.saeteo_audit(p_actor,'questions.close','question',r.id,1);
  return to_jsonb(r) - 'ticket_hash';
end;
$$;

-- 운영진이 별도로 작성한 공개용 문구만 공개 Q&A로 저장. 원문을 복사하지 않는다.
create function public.saeteo_admin_publish_question_public(p_actor uuid, p_id uuid, p_expected_version bigint,
  p_public_id uuid, p_category text, p_question text, p_answer text, p_publish boolean)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare q public.saeteo_qna_private%rowtype; pq public.saeteo_public_qa%rowtype;
begin
  perform public.saeteo_require_admin(p_actor);
  select * into q from public.saeteo_qna_private where id = p_id for update;
  if q.id is null then raise exception 'not found'; end if;
  if q.row_version is distinct from p_expected_version then raise exception 'conflict: question changed'; end if;
  if q.public_item_id is not null then raise exception 'conflict: already linked'; end if;
  if p_public_id is null or p_question is null or p_answer is null
     or btrim(p_question) = btrim(q.question) then
    raise exception 'invalid public text (write a separate public version)';
  end if;
  insert into public.saeteo_public_qa(id,kind,category,question,answer,sort_order,is_published,published_at)
  values (p_public_id,'qna',coalesce(nullif(btrim(p_category),''),'기타'),btrim(p_question),btrim(p_answer),0,
          coalesce(p_publish,false), case when coalesce(p_publish,false) then now() end)
  returning * into pq;
  update public.saeteo_qna_private set public_item_id = pq.id where id = q.id;
  perform public.saeteo_audit(p_actor,'questions.publishPublic','public_qa',pq.id,1);
  return to_jsonb(pq);
end;
$$;

-- ───────── 신청 명단 ─────────
-- 행 검증 공통. 오류 메시지 배열(빈 배열이면 정상). 원본 값은 오류에 포함하지 않는다.
create function public.saeteo_participant_row_errors(x jsonb)
returns text[] language plpgsql immutable security invoker set search_path = ''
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
  return e;
end;
$$;

-- 개별 추가/수정. 상태·신청ID가 바뀌지 않으면 해당 열을 UPDATE 대상에 넣지 않아 조 편성 스냅샷을 유지.
-- 미확정/취소로 바꾸면 같은 UPDATE에서 group_id=null.
create function public.saeteo_admin_save_participant(p_actor uuid, p_id uuid, p_expected_version bigint, p_data jsonb)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  cur public.saeteo_participants%rowtype; r public.saeteo_participants%rowtype;
  errs text[]; v_name text; v_ref text; v_status text;
begin
  perform public.saeteo_require_admin(p_actor);
  if p_id is null then raise exception 'invalid participant'; end if;
  errs := public.saeteo_participant_row_errors(p_data);
  if cardinality(errs) > 0 then raise exception 'invalid participant: %', array_to_string(errs,', '); end if;
  v_name := public.saeteo_norm_name(p_data->>'name');
  v_ref := p_data->>'application_ref';
  v_status := p_data->>'application_status';
  if p_expected_version is null then
    begin
      insert into public.saeteo_participants(id,application_ref,name,phone_last4,department,application_status)
      values (p_id, v_ref, v_name, p_data->>'phone_last4', btrim(p_data->>'department'), v_status)
      returning * into r;
    exception when unique_violation then raise exception 'conflict: duplicate application ref or id';
    end;
    perform public.saeteo_audit(p_actor,'participants.create','participant',r.id,1);
    return to_jsonb(r);
  end if;

  select * into cur from public.saeteo_participants where id = p_id for update;
  if cur.id is null or cur.row_version <> p_expected_version then raise exception 'conflict: participant changed'; end if;
  if cur.application_ref = v_ref and cur.application_status = v_status then
    update public.saeteo_participants set name = v_name, phone_last4 = p_data->>'phone_last4',
      department = btrim(p_data->>'department')
    where id = p_id returning * into r;
  else
    begin
      update public.saeteo_participants set application_ref = v_ref, application_status = v_status,
        name = v_name, phone_last4 = p_data->>'phone_last4', department = btrim(p_data->>'department'),
        group_id = case when v_status = 'confirmed' then group_id else null end
      where id = p_id returning * into r;
    exception when unique_violation then raise exception 'conflict: duplicate application ref';
    end;
  end if;
  perform public.saeteo_audit(p_actor,'participants.save','participant',r.id,1);
  return to_jsonb(r);
end;
$$;

create function public.saeteo_admin_cancel_participant(p_actor uuid, p_id uuid, p_expected_version bigint)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare r public.saeteo_participants%rowtype;
begin
  perform public.saeteo_require_admin(p_actor);
  update public.saeteo_participants set application_status = 'cancelled', group_id = null
  where id = p_id and row_version = p_expected_version returning * into r;
  if r.id is null then raise exception 'conflict: participant changed'; end if;
  perform public.saeteo_audit(p_actor,'participants.cancel','participant',r.id,1);
  return to_jsonb(r);
end;
$$;

-- CSV 미리보기: 행별 new/unchanged/changed/error 및 기존 row_version. 쓰기 없음.
create function public.saeteo_admin_preview_participants(p_actor uuid, p_rows jsonb)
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
      select ord, x, public.saeteo_participant_row_errors(x) errs
      from jsonb_array_elements(p_rows) with ordinality as t(x,ord)
    ), dup as (
      select x->>'application_ref' ref from input group by 1 having count(*) > 1
    ), same_person as (
      -- 같은 이름+뒷자리(파일 내 또는 DB의 다른 신청 ID). 자동 병합하지 않고 경고만.
      select i.ord from input i
      where cardinality(i.errs) = 0 and (
        exists (select 1 from input j where j.ord <> i.ord and cardinality(j.errs)=0
          and public.saeteo_norm_name(j.x->>'name') = public.saeteo_norm_name(i.x->>'name')
          and j.x->>'phone_last4' = i.x->>'phone_last4')
        or exists (select 1 from public.saeteo_participants p
          where p.name = public.saeteo_norm_name(i.x->>'name') and p.phone_last4 = i.x->>'phone_last4'
            and p.application_ref <> i.x->>'application_ref'))
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'row', i.ord,
      'application_ref', case when cardinality(i.errs)=0 then i.x->>'application_ref' end,
      'result', case
         when cardinality(i.errs) > 0 or d.ref is not null then 'error'
         when p.id is null then 'new'
         when p.name = public.saeteo_norm_name(i.x->>'name') and p.phone_last4 = i.x->>'phone_last4'
           and p.department = btrim(i.x->>'department') and p.application_status = i.x->>'application_status' then 'unchanged'
         else 'changed' end,
      'errors', to_jsonb(i.errs || case when d.ref is not null then array['파일 내 신청 ID 중복']::text[] else '{}'::text[] end),
      'changed_fields', case when p.id is not null and cardinality(i.errs)=0 then to_jsonb(array_remove(array[
          case when p.name <> public.saeteo_norm_name(i.x->>'name') then 'name' end,
          case when p.phone_last4 <> i.x->>'phone_last4' then 'phone_last4' end,
          case when p.department <> btrim(i.x->>'department') then 'department' end,
          case when p.application_status <> i.x->>'application_status' then 'application_status' end],null)) end,
      'current', case when p.id is not null and cardinality(i.errs)=0 then jsonb_build_object(
          'name',p.name,'phone_last4',p.phone_last4,'department',p.department,'application_status',p.application_status) end,
      'expected_row_version', p.row_version,
      'warning', case when exists(select 1 from same_person s where s.ord=i.ord) then '같은 이름+뒷자리 존재(동명이인 가능, 자동 병합 안 함)' end
    ) order by i.ord),'[]'::jsonb)
    from input i
    left join dup d on d.ref = i.x->>'application_ref'
    left join public.saeteo_participants p on p.application_ref = i.x->>'application_ref' and cardinality(i.errs)=0
  );
end;
$$;

-- CSV 등록: 전체 재검증, 기존 ID는 미리보기의 expected_row_version과 일치해야 함(아니면 전체 롤백).
-- unchanged 행은 쓰지 않음. 상태/ID 미변경 행은 해당 열을 UPDATE하지 않음.
create function public.saeteo_admin_import_participants(p_actor uuid, p_rows jsonb)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  preview jsonb; x jsonb; pv jsonb; i integer := 0;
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
    if pv->>'result' = 'new' then
      if x ? 'expected_row_version' and x->'expected_row_version' <> 'null'::jsonb then
        raise exception 'conflict: row % was deleted or changed', i; end if;
      insert into public.saeteo_participants(application_ref,name,phone_last4,department,application_status)
      values (x->>'application_ref', public.saeteo_norm_name(x->>'name'), x->>'phone_last4', btrim(x->>'department'), x->>'application_status');
      created := created + 1;
    else
      if (x->>'expected_row_version') is null or (x->>'expected_row_version')::bigint <> (pv->>'expected_row_version')::bigint then
        raise exception 'conflict: row % changed since preview', i; end if;
      if pv->>'result' = 'unchanged' then skipped := skipped + 1; continue; end if;
      select * into cur from public.saeteo_participants where application_ref = x->>'application_ref' for update;
      if cur.application_status = x->>'application_status' then
        update public.saeteo_participants set name = public.saeteo_norm_name(x->>'name'),
          phone_last4 = x->>'phone_last4', department = btrim(x->>'department')
        where id = cur.id;
      else
        update public.saeteo_participants set application_status = x->>'application_status',
          name = public.saeteo_norm_name(x->>'name'), phone_last4 = x->>'phone_last4', department = btrim(x->>'department'),
          group_id = case when x->>'application_status' = 'confirmed' then group_id else null end
        where id = cur.id;
      end if;
      updated := updated + 1;
    end if;
  end loop;
  perform public.saeteo_audit(p_actor,'participants.importCommit','participant',null,created + updated);
  return jsonb_build_object('created',created,'updated',updated,'unchanged',skipped);
end;
$$;

-- 조 편성 미리보기: 쓰기 없음. 현재 revision과 행별 오류, 누락된 확정자 ID 반환.
create function public.saeteo_admin_preview_group_batch(p_actor uuid, p_rows jsonb)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$
declare n integer;
begin
  perform public.saeteo_require_admin(p_actor);
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'invalid batch payload'; end if;
  n := jsonb_array_length(p_rows);
  if n < 1 or n > 2000 then raise exception 'invalid batch size'; end if;
  return (
    with input as (
      select ord, x,
        case when jsonb_typeof(x) = 'object' then x->>'application_ref' end ref,
        case when jsonb_typeof(x) = 'object' then x->>'group_code' end code,
        case when jsonb_typeof(x) = 'object' then x->>'group_name' end gname
      from jsonb_array_elements(p_rows) with ordinality t(x,ord)
    ), checked as (
      select i.*, p.application_status st, array_remove(array[
        case when i.ref is null or char_length(i.ref) not between 1 and 160 or i.ref <> btrim(i.ref) then '신청 ID 형식 오류' end,
        case when i.code is null or char_length(i.code) not between 1 and 32 or i.code <> btrim(i.code) then '조 코드 오류' end,
        case when i.gname is null or char_length(i.gname) not between 1 and 80 or i.gname <> btrim(i.gname) then '조명 오류(빈 값 불가)' end,
        case when i.ref is not null and (select count(*) from input j where j.ref = i.ref) > 1 then '신청 ID 중복' end,
        case when i.ref is not null and p.id is null then '존재하지 않는 신청 ID' end,
        case when p.id is not null and p.application_status <> 'confirmed' then '참가 확정자가 아님(접수/취소)' end,
        case when i.code is not null and (select count(distinct j.gname) from input j where j.code = i.code) > 1 then '같은 조 코드에 다른 조명' end
      ], null) errs
      from input i left join public.saeteo_participants p on p.application_ref = i.ref
    )
    select jsonb_build_object(
      'group_revision', (select group_revision from public.saeteo_settings where id=1),
      'confirmed_total', (select count(*) from public.saeteo_participants where application_status='confirmed'),
      'row_count', n,
      'errors', coalesce((select jsonb_agg(jsonb_build_object('row',ord,'errors',to_jsonb(errs)) order by ord) from checked where cardinality(errs)>0),'[]'::jsonb),
      'missing_confirmed_refs', coalesce((select jsonb_agg(p.application_ref order by p.application_ref)
         from public.saeteo_participants p where p.application_status='confirmed'
           and not exists (select 1 from input i where i.ref = p.application_ref)),'[]'::jsonb),
      'groups', coalesce((select jsonb_agg(jsonb_build_object('group_code',code,'group_name',gname,'count',c) order by code)
         from (select code, min(gname) gname, count(*) c from checked where cardinality(errs)=0 group by code) g),'[]'::jsonb)
    )
  );
end;
$$;

create function public.saeteo_admin_group_summary(p_actor uuid)
returns jsonb language plpgsql stable security invoker set search_path = ''
as $$
begin
  perform public.saeteo_require_admin(p_actor);
  return jsonb_build_object(
    'settings', (select jsonb_build_object('group_revision',group_revision,'group_batch_applied_at',group_batch_applied_at,
        'group_lookup_enabled',group_lookup_enabled) from public.saeteo_settings where id=1),
    'confirmed_total', (select count(*) from public.saeteo_participants where application_status='confirmed'),
    'unassigned_confirmed', (select count(*) from public.saeteo_participants where application_status='confirmed' and group_id is null),
    'groups', coalesce((select jsonb_agg(jsonb_build_object('group_code',g.group_code,'group_name',g.group_name,'count',
        (select count(*) from public.saeteo_participants p where p.group_id=g.id)) order by g.group_code)
      from public.saeteo_groups g where exists (select 1 from public.saeteo_participants p where p.group_id=g.id)),'[]'::jsonb)
  );
end;
$$;

-- ───────── 운영진 계정 (owner) ─────────
-- 마지막 활성 owner의 비활성화/강등 금지. saeteo_admins 잠금으로 동시 변경 직렬화.
create function public.saeteo_admin_save_admin(p_actor uuid, p_user_id uuid, p_display_name text, p_role text, p_active boolean)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare r public.saeteo_admins%rowtype;
begin
  perform public.saeteo_require_admin(p_actor, true);
  if p_user_id is null or p_role not in ('owner','editor') or p_active is null
     or p_display_name is null or char_length(btrim(p_display_name)) not between 1 and 80 then
    raise exception 'invalid admin';
  end if;
  lock table public.saeteo_admins in share row exclusive mode;
  begin
    insert into public.saeteo_admins(user_id,display_name,role,active)
    values (p_user_id, btrim(p_display_name), p_role, p_active)
    on conflict (user_id) do update set display_name = excluded.display_name, role = excluded.role, active = excluded.active
    returning * into r;
  exception when foreign_key_violation then raise exception 'not found: auth user';
  end;
  if not exists (select 1 from public.saeteo_admins where active and role = 'owner') then
    raise exception 'last owner: at least one active owner is required';
  end if;
  perform public.saeteo_audit(p_actor,'admins.save','admin',p_user_id,1);
  return to_jsonb(r);
end;
$$;

-- 내보내기/양식 다운로드 감사 기록(owner 전용 작업). 내용은 기록하지 않음.
create function public.saeteo_admin_log_export(p_actor uuid, p_action text, p_count integer)
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  perform public.saeteo_require_admin(p_actor, true);
  if p_action not in ('participants.export','participants.assignmentTemplate') then raise exception 'invalid export action'; end if;
  perform public.saeteo_audit(p_actor,p_action,'participant',null,p_count);
end;
$$;

-- 만료 rate limit bucket 정리(Edge가 가끔 호출 또는 DB 소유자 스케줄).
create function public.saeteo_purge_rate_limits()
returns integer language plpgsql security invoker set search_path = ''
as $$
declare n integer;
begin
  delete from public.saeteo_rate_limits where expires_at < now() - interval '1 hour';
  get diagnostics n = row_count;
  return n;
end;
$$;

-- 권한: 새 함수 전부 service_role 전용.
do $$
declare f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in (
      'saeteo_require_admin','saeteo_audit','saeteo_norm_name','saeteo_admin_dashboard','saeteo_admin_update_settings',
      'saeteo_admin_save_notice','saeteo_admin_save_public_qa','saeteo_admin_set_published','saeteo_admin_delete_content',
      'saeteo_submit_question','saeteo_question_result','saeteo_admin_answer_question','saeteo_admin_close_question',
      'saeteo_admin_publish_question_public','saeteo_participant_row_errors','saeteo_admin_save_participant',
      'saeteo_admin_cancel_participant','saeteo_admin_preview_participants','saeteo_admin_import_participants',
      'saeteo_admin_preview_group_batch','saeteo_admin_group_summary','saeteo_admin_save_admin','saeteo_admin_log_export',
      'saeteo_purge_rate_limits')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;

commit;
