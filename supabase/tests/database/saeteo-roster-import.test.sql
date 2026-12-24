-- ColorYourKU: 신청 명단 가져오기 보호·학부별 집계·Google Forms 설정(20261224000100) pgTAP. 빈 local DB 전용, 합성 데이터만, rollback.
begin;
set local search_path = public, extensions, pg_catalog;
do $$
begin
  if exists(select 1 from public.saeteo_participants) or exists(select 1 from public.saeteo_admins)
  then raise exception 'Use only an empty disposable local ColorYourKU DB'; end if;
end;
$$;
select no_plan();

insert into auth.users(id,email) values
 ('40000000-0000-4000-8000-000000000001','imp-owner@example.invalid'),
 ('40000000-0000-4000-8000-000000000002','imp-editor@example.invalid');
insert into public.saeteo_admins(user_id,display_name,role) values
 ('40000000-0000-4000-8000-000000000001','IMP owner','owner'),
 ('40000000-0000-4000-8000-000000000002','IMP editor','editor');

-- 권한
select ok(not has_function_privilege('anon','public.saeteo_admin_participant_stats(uuid)','EXECUTE'),'anon은 집계 불가');
select ok(not has_function_privilege('authenticated','public.saeteo_admin_save_form_config(uuid,bigint,text,text,jsonb,text)','EXECUTE'),'로그인 사용자는 폼 설정 불가');
select ok(not has_table_privilege('authenticated','public.saeteo_google_form_config','SELECT'),'폼 설정 표 직접 접근 불가');
select ok((select relrowsecurity from pg_class where oid='public.saeteo_google_form_config'::regclass),'폼 설정 표 RLS');

-- 1000행까지 허용, 1001행 거부
select lives_ok($q$select public.saeteo_admin_preview_participants('40000000-0000-4000-8000-000000000002'::uuid,
  (select jsonb_agg(jsonb_build_object('application_ref','N-'||g,'name','가상'||g,'phone_last4',lpad(g::text,4,'0'),
     'department','가상학과','application_status','pending')) from generate_series(1,1000) g))$q$,'1000행 미리보기 허용');
select throws_ok($q$select public.saeteo_admin_preview_participants('40000000-0000-4000-8000-000000000002'::uuid,
  (select jsonb_agg(jsonb_build_object('application_ref','N-'||g)) from generate_series(1,1001) g))$q$,
  'P0001','invalid import size (1-1000 rows)','1001행 거부');

-- 기존 명단: 확정자 1명(BME), 접수 1명
select is(public.saeteo_admin_import_participants('40000000-0000-4000-8000-000000000002'::uuid,$j$[
 {"application_ref":"I-1","name":"가상하나","phone_last4":"0007","department":"가상학과","division":"BME","application_status":"confirmed"},
 {"application_ref":"I-2","name":"가상둘","phone_last4":"0100","department":"가상학과","division":"HPM","application_status":"pending"}]$j$::jsonb)->>'created','2','초기 등록');

-- 미리보기: 신규/변경/변경없음/오류/중복/확인 필요
create temp table pv as select public.saeteo_admin_preview_participants('40000000-0000-4000-8000-000000000002'::uuid,$j$[
 {"application_ref":"I-1","name":"가상하나","phone_last4":"0007","department":"가상학과","division":"BME","application_status":"pending"},
 {"application_ref":"I-2","name":"가상둘","phone_last4":"0100","department":"가상학과","division":"HPM","application_status":"pending"},
 {"application_ref":"I-3","name":"가상하나","phone_last4":"0007","department":"가상학과","division":"BME","application_status":"pending"},
 {"application_ref":"I-4","name":"가상넷","phone_last4":"12","department":"가상학과","application_status":"pending"},
 {"application_ref":"I-5","name":"가상다섯","phone_last4":"0555","department":"가상학과","division":"보건환경융합과학부","application_status":"confirmed"}]$j$::jsonb) v;
select is((select string_agg(e->>'result',',' order by (e->>'row')::int) from pv, jsonb_array_elements(v) e),
  'changed,unchanged,new,error,new','결과 분류');
select is((select (v->0->>'needs_confirm')::boolean from pv),true,'확정자 상태 변경은 확인 필요');
select is((select (v->1->>'needs_confirm')::boolean from pv),false,'접수 상태 행은 확인 불필요');
select is((select (v->2->>'duplicate_in_db')::boolean from pv),true,'다른 신청 ID의 같은 이름+뒷자리 = 중복 표시');
select is((select v->3->'errors'->>0 from pv),'전화번호 뒷자리 4개 오류(문자열 4자리)','행별 오류 메시지');
select is((select v->4->>'division_code' from pv),'HES','학부 이름 매핑');

-- 확인 없이 확정 상태 변경 시 전체 거부(신규 행도 저장되지 않음)
select throws_ok($q$select public.saeteo_admin_import_participants('40000000-0000-4000-8000-000000000002'::uuid,
  jsonb_build_array(
   jsonb_build_object('application_ref','I-1','name','가상하나','phone_last4','0007','department','가상학과','division','BME','application_status','pending',
     'expected_row_version',(select row_version from public.saeteo_participants where application_ref='I-1')),
   jsonb_build_object('application_ref','I-6','name','가상여섯','phone_last4','0606','department','가상학과','application_status','pending')))$q$,
  'P0001',null,'확정자 상태를 확인 없이 바꾸면 전체 거부');
select is((select application_status from public.saeteo_participants where application_ref='I-1'),'confirmed','확정 상태 유지');
select is((select count(*) from public.saeteo_participants where application_ref='I-6'),0::bigint,'부분 저장 없음');

-- 학부 변경도 확인 필요
select is((public.saeteo_admin_preview_participants('40000000-0000-4000-8000-000000000002'::uuid,$j$[
 {"application_ref":"I-1","name":"가상하나","phone_last4":"0007","department":"가상학과","division":"HPM","application_status":"confirmed"}]$j$::jsonb)->0->>'needs_confirm')::boolean,
 true,'확정자 학부 변경도 확인 필요');
-- 이름만 바뀌면 확인 불필요, 상태 유지
select is((public.saeteo_admin_preview_participants('40000000-0000-4000-8000-000000000002'::uuid,$j$[
 {"application_ref":"I-1","name":"가상하나둘","phone_last4":"0007","department":"가상학과","division":"BME","application_status":"confirmed"}]$j$::jsonb)->0->>'needs_confirm')::boolean,
 false,'확정자 이름 수정은 확인 불필요');

-- 행별 확인이 있으면 반영
select is(public.saeteo_admin_import_participants('40000000-0000-4000-8000-000000000002'::uuid,
  jsonb_build_array(jsonb_build_object('application_ref','I-1','name','가상하나','phone_last4','0007','department','가상학과','division','BME',
     'application_status','cancelled','confirm_change',true,
     'expected_row_version',(select row_version from public.saeteo_participants where application_ref='I-1'))))->>'updated','1','확인한 행만 상태 변경');
select is((select application_status from public.saeteo_participants where application_ref='I-1'),'cancelled','변경 반영');

-- 집계
select is((public.saeteo_admin_participant_stats('40000000-0000-4000-8000-000000000002'::uuid)->'divisions'->0->>'cancelled'),'1','학부별 상태 집계(BME 취소 1)');
select is((public.saeteo_admin_participant_stats('40000000-0000-4000-8000-000000000002'::uuid)->'divisions'->1->>'pending'),'1','HPM 접수 1');
select is((public.saeteo_admin_participant_stats('40000000-0000-4000-8000-000000000002'::uuid)->>'total'),'2','전체 인원');

-- Google Forms 설정: owner만, 필수 매핑, 버전 충돌
select throws_ok($q$select public.saeteo_admin_save_form_config('40000000-0000-4000-8000-000000000002'::uuid,1,'1FAIpQLSdTESTFORMID123','가상 폼',
  '{"name":"1a2b","phone":"3c4d","division":"5e6f"}'::jsonb,'full')$q$,'P0001','not authorized','editor는 폼 연결 불가');
select throws_ok($q$select public.saeteo_admin_save_form_config('40000000-0000-4000-8000-000000000001'::uuid,1,'1FAIpQLSdTESTFORMID123','가상 폼',
  '{"name":"1a2b"}'::jsonb,'full')$q$,'P0001','invalid mapping: name, phone and division questions are required','필수 질문 매핑');
select throws_ok($q$select public.saeteo_admin_save_form_config('40000000-0000-4000-8000-000000000001'::uuid,1,'bad id!','가상 폼',
  '{"name":"1a2b","phone":"3c4d","division":"5e6f"}'::jsonb,'full')$q$,'P0001','invalid form id','폼 ID 형식');
select throws_ok($q$select public.saeteo_admin_save_form_config('40000000-0000-4000-8000-000000000001'::uuid,1,'1FAIpQLSdTESTFORMID123','가상 폼',
  '{"name":"1a2b","phone":"3c4d","division":"5e6f","student_id":"x"}'::jsonb,'full')$q$,'P0001','invalid mapping key','허용하지 않는 매핑 키(학번 등)');
select is((public.saeteo_admin_save_form_config('40000000-0000-4000-8000-000000000001'::uuid,1,'1FAIpQLSdTESTFORMID123','가상 폼',
  '{"name":"1a2b","phone":"3c4d","division":"5e6f","department":null}'::jsonb,'full'))->>'row_version','2','owner 저장');
select throws_ok($q$select public.saeteo_admin_save_form_config('40000000-0000-4000-8000-000000000001'::uuid,1,null,null,'{}'::jsonb,'full')$q$,
  'P0001',null,'오래된 버전으로 저장하면 충돌');
select lives_ok($q$select public.saeteo_admin_mark_form_sync('40000000-0000-4000-8000-000000000002'::uuid)$q$,'editor 동기화 기록');
select is((public.saeteo_admin_get_form_config('40000000-0000-4000-8000-000000000002'::uuid)->>'row_version'),'2','동기화 기록은 설정 버전을 바꾸지 않음');
select ok((select last_synced_at is not null from public.saeteo_google_form_config),'마지막 동기화 시각');
select is((select count(*) from public.saeteo_admin_audit where action in ('forms.configSave','forms.sync')),2::bigint,'감사 기록');

-- 서버 역할(service_role)로 실제 저장·기록·가져오기 경로(권한 누락 회귀 방지)
set local role service_role;
select lives_ok($q$select public.saeteo_admin_save_form_config('40000000-0000-4000-8000-000000000001'::uuid,2,null,null,'{}'::jsonb,'last4')$q$,'service_role로 폼 설정 저장(연결 해제)');
select lives_ok($q$select public.saeteo_admin_mark_form_sync('40000000-0000-4000-8000-000000000002'::uuid)$q$,'service_role로 동기화 기록');
select lives_ok($q$select public.saeteo_admin_participant_stats('40000000-0000-4000-8000-000000000002'::uuid)$q$,'service_role로 집계');
reset role;

select * from finish();
rollback;
