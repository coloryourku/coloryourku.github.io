-- ColorYourKU: 학부별 조 편성(20261224000000) pgTAP 회귀 테스트. 오직 빈 local Supabase DB 전용.
-- 합성 데이터만 사용하고 마지막에 rollback. 운영/원격 DB에서 실행 금지.
begin;
set local search_path = public, extensions, pg_catalog;
do $$
begin
  if exists(select 1 from public.saeteo_participants) or exists(select 1 from public.saeteo_admins)
  then raise exception 'Use only an empty disposable local ColorYourKU DB'; end if;
end;
$$;
select no_plan();

-- 구조·권한
select is((select string_agg(code||'='||name, ',' order by sort_order) from public.saeteo_divisions),
  'BME=바이오의공학부,HPM=보건정책관리학부,BSM=바이오시스템의과학부,HES=보건환경융합과학부','4개 학부와 고유 코드');
select is((select count(*) from public.saeteo_division_group_state),4::bigint,'학부별 반영 상태 4개');
select ok(not has_table_privilege('anon','public.saeteo_divisions','SELECT'),'anon은 학부 표를 직접 읽지 못함');
select ok(not has_table_privilege('authenticated','public.saeteo_division_group_state','SELECT'),'로그인 사용자도 상태 표 직접 접근 불가');
select ok(not has_function_privilege('anon','public.saeteo_apply_division_group_batch(jsonb,uuid,text,bigint)','EXECUTE'),'anon은 학부별 반영 불가');
select ok(not has_function_privilege('authenticated','public.saeteo_admin_preview_division_group_batch(uuid,text,jsonb)','EXECUTE'),'로그인 사용자는 학부별 미리보기 불가');
select ok(has_function_privilege('service_role','public.saeteo_apply_division_group_batch(jsonb,uuid,text,bigint)','EXECUTE'),'서버만 실행');
select ok((select relrowsecurity from pg_class where oid='public.saeteo_divisions'::regclass),'학부 표 RLS');

-- 합성 운영진/참가자
insert into auth.users(id,email) values
 ('30000000-0000-4000-8000-000000000001','div-owner@example.invalid'),
 ('30000000-0000-4000-8000-000000000002','div-editor@example.invalid');
insert into public.saeteo_admins(user_id,display_name,role) values
 ('30000000-0000-4000-8000-000000000001','DIV owner','owner'),
 ('30000000-0000-4000-8000-000000000002','DIV editor','editor');

-- 학부 지정: 학부 열(코드·이름) 또는 학과가 학부 이름일 때. 확정자는 학부 필수.
select is(public.saeteo_division_of(' 보건 정책관리학부 '),'HPM','이름(공백 무시)으로 학부 코드');
select is(public.saeteo_division_of('bme'),'BME','코드 대소문자 무시');
select is(public.saeteo_division_of('보건학과'),null,'추측 매핑 없음');
select throws_ok($q$select public.saeteo_admin_save_participant('30000000-0000-4000-8000-000000000002'::uuid,gen_random_uuid(),null,
  '{"application_ref":"D-X","name":"가상","phone_last4":"0001","department":"가상학과","application_status":"confirmed"}'::jsonb)$q$,
  'P0001',null,'학부 없는 참가 확정자 거부');
select throws_ok($q$select public.saeteo_admin_save_participant('30000000-0000-4000-8000-000000000002'::uuid,gen_random_uuid(),null,
  '{"application_ref":"D-X","name":"가상","phone_last4":"0001","department":"가상학과","application_status":"pending","division":"공대"}'::jsonb)$q$,
  'P0001',null,'없는 학부 이름 거부');
select lives_ok($q$select public.saeteo_admin_save_participant('30000000-0000-4000-8000-000000000002'::uuid,gen_random_uuid(),null,
  '{"application_ref":"D-P","name":"가상접수","phone_last4":"0002","department":"가상학과","application_status":"pending"}'::jsonb)$q$,
  '접수 상태는 학부 없이도 저장 가능');
select throws_ok($q$insert into public.saeteo_participants(application_ref,name,phone_last4,department,application_status)
  values('D-RAW','가상','0003','가상학과','confirmed')$q$,'23514',null,'DB 제약: 학부 없는 확정자 직접 입력 불가');

select is(public.saeteo_admin_import_participants('30000000-0000-4000-8000-000000000002'::uuid,$j$[
  {"application_ref":"A-1","name":"가상에이일","phone_last4":"0011","department":"바이오의공학부","application_status":"confirmed"},
  {"application_ref":"A-2","name":"가상에이이","phone_last4":"0012","department":"의공 전공","division":"BME","application_status":"confirmed"},
  {"application_ref":"B-1","name":"가상비일","phone_last4":"0021","department":"정책","division":"보건정책관리학부","application_status":"confirmed"},
  {"application_ref":"B-2","name":"가상비이","phone_last4":"0022","department":"보건정책관리학부","application_status":"confirmed"},
  {"application_ref":"B-3","name":"가상비삼","phone_last4":"0023","department":"보건정책관리학부","application_status":"cancelled"},
  {"application_ref":"C-1","name":"가상씨일","phone_last4":"0031","department":"바이오시스템의과학부","application_status":"pending"}
]$j$::jsonb),'{"created":6,"updated":0,"unchanged":0}'::jsonb,'학부 포함 명단 등록');
select is((select string_agg(application_ref||':'||coalesce(division_code,'-'),',' order by application_ref) from public.saeteo_participants where application_ref <> 'D-P'),
  'A-1:BME,A-2:BME,B-1:HPM,B-2:HPM,B-3:HPM,C-1:BSM','학부 연결');

-- 학부별 미리보기: 다른 학부·취소자·중복·누락 표시
select is(jsonb_path_query_array(public.saeteo_admin_preview_division_group_batch('30000000-0000-4000-8000-000000000002'::uuid,'BME',$j$[
  {"application_ref":"A-1","group_code":"1","group_name":"1조"},
  {"application_ref":"A-1","group_code":"2","group_name":"2조"},
  {"application_ref":"B-1","group_code":"1","group_name":"1조"},
  {"application_ref":"B-3","group_code":"1","group_name":"1조"},
  {"application_ref":"A-2","group_code":"1","group_name":"1조","division":"HPM"}
]$j$::jsonb),'$.errors[*].row'),'[1,2,3,4,5]'::jsonb,'중복·다른 학부·취소자·학부 열 불일치 행 모두 오류');
select is(public.saeteo_admin_preview_division_group_batch('30000000-0000-4000-8000-000000000002'::uuid,'BME',
  '[{"application_ref":"A-1","group_code":"1","group_name":"1조"}]'::jsonb)->'missing_confirmed_refs','["A-2"]'::jsonb,'그 학부의 누락 확정자만 표시');
select throws_ok($q$select public.saeteo_admin_preview_division_group_batch('30000000-0000-4000-8000-000000000002'::uuid,'XXX','[]'::jsonb)$q$,'P0001','invalid division','없는 학부 코드 거부');

-- 학부별 반영: 실패는 부분 저장 없음
select throws_ok($q$select public.saeteo_apply_division_group_batch(
  '[{"application_ref":"A-1","group_code":"1","group_name":"1조"},{"application_ref":"B-1","group_code":"1","group_name":"1조"}]'::jsonb,
  '30000000-0000-4000-8000-000000000002'::uuid,'BME',(select revision from public.saeteo_division_group_state where division_code='BME'))$q$,
  'P0001','invalid row: participant is not a confirmed member of this division','다른 학부 참가자 섞이면 전체 거부');
select throws_ok($q$select public.saeteo_apply_division_group_batch(
  '[{"application_ref":"A-1","group_code":"1","group_name":"1조"}]'::jsonb,
  '30000000-0000-4000-8000-000000000002'::uuid,'BME',(select revision from public.saeteo_division_group_state where division_code='BME'))$q$,
  'P0001','batch must cover every confirmed participant of the division exactly once','학부 확정자 누락 거부');
select throws_ok($q$select public.saeteo_apply_division_group_batch(
  '[{"application_ref":"A-1","group_code":"1","group_name":"1조"},{"application_ref":"A-1","group_code":"2","group_name":"2조"}]'::jsonb,
  '30000000-0000-4000-8000-000000000002'::uuid,'BME',(select revision from public.saeteo_division_group_state where division_code='BME'))$q$,
  'P0001','duplicate application ref','중복 배정 거부');
select throws_ok($q$select public.saeteo_apply_division_group_batch(
  '[{"application_ref":"A-1","group_code":"1","group_name":"1조"},{"application_ref":"A-2","group_code":"1","group_name":"일조"}]'::jsonb,
  '30000000-0000-4000-8000-000000000002'::uuid,'BME',(select revision from public.saeteo_division_group_state where division_code='BME'))$q$,
  'P0001','inconsistent group name','같은 학부 같은 조 코드에 다른 조명 거부');
select throws_ok($q$select public.saeteo_apply_division_group_batch(
  '[{"application_ref":"A-1","group_code":"1","group_name":"1조"},{"application_ref":"A-2","group_code":"2","group_name":"2조"}]'::jsonb,
  '30000000-0000-4000-8000-000000000002'::uuid,'BME',(select revision from public.saeteo_division_group_state where division_code='BME') - 1)$q$,
  'P0001','stale group preview','낡은 학부 revision 거부');
select is((select count(*) from public.saeteo_participants where group_id is not null),0::bigint,'실패한 반영은 아무것도 저장하지 않음');
select is((select count(*) from public.saeteo_groups),0::bigint,'실패한 반영은 조도 만들지 않음');

-- 정상 반영: 두 학부가 같은 조 번호 사용
select is(public.saeteo_apply_division_group_batch(
  '[{"application_ref":"A-1","group_code":"1","group_name":"1조"},{"application_ref":"A-2","group_code":"2","group_name":"2조"}]'::jsonb,
  '30000000-0000-4000-8000-000000000002'::uuid,'BME',(select revision from public.saeteo_division_group_state where division_code='BME'))->>'complete','false',
  'BME 반영(다른 학부 미반영이라 아직 발표 불가)');
select ok((select group_batch_applied_at is null from public.saeteo_settings where id=1),'일부 학부만 반영되면 전체 반영 시각 없음');
select throws_ok($q$select public.saeteo_set_group_publication(true,'30000000-0000-4000-8000-000000000001'::uuid,(select group_revision from public.saeteo_settings where id=1))$q$,
  'P0001','valid complete batch required','학부 하나라도 미반영이면 발표 불가');
select is(public.saeteo_apply_division_group_batch(
  '[{"application_ref":"B-2","group_code":"1","group_name":"1조"},{"application_ref":"B-1","group_code":"1","group_name":"1조","division":"보건정책관리학부"}]'::jsonb,
  '30000000-0000-4000-8000-000000000002'::uuid,'HPM',(select revision from public.saeteo_division_group_state where division_code='HPM'))->>'complete','true',
  'HPM 반영으로 전체 완료(확정자 없는 학부는 대상 아님)');
select is((select count(*) from public.saeteo_groups where group_code='1'),2::bigint,'학부마다 같은 조 번호 1 사용');
select is((select string_agg(group_key,',' order by group_key) from public.saeteo_groups),'BME:1,BME:2,HPM:1','내부 구분 키 = 학부 코드:조 번호');
select is((select count(*) from public.saeteo_participants p join public.saeteo_groups g on g.id=p.group_id where g.division_code<>p.division_code),
  0::bigint,'참가자와 조의 학부 모두 일치');
select is((select count(*) from public.saeteo_participants where application_status<>'confirmed' and group_id is not null),0::bigint,'취소·접수자는 조 없음');

-- DB 제약: 다른 학부 조로 직접 바꾸기·학부 없는 조 만들기 불가
select throws_ok($q$update public.saeteo_participants set group_id=(select id from public.saeteo_groups where group_key='HPM:1') where application_ref='A-1'$q$,
  '23503',null,'다른 학부 조로 배정 불가(복합 외래키)');
select throws_ok($q$insert into public.saeteo_groups(group_code,group_name) values('9','학부 없는 조')$q$,'23514',null,'학부 없는 새 조 불가');
select throws_ok($q$insert into public.saeteo_groups(division_code,group_code,group_name) values('BME','1','중복')$q$,'23505',null,'같은 학부 같은 조 코드 중복 불가');
select throws_ok($q$update public.saeteo_groups set division_code='HES' where group_key='BME:1'$q$,'23503',null,'배정된 조의 학부 변경 불가');
select throws_ok($q$update public.saeteo_participants set application_status='cancelled' where application_ref='A-1'$q$,'23514',null,'조를 유지한 채 취소 불가');

-- 발표 후 한 학부 수정: 그 학부만 무효, 다른 학부 배정은 그대로
select lives_ok($q$select public.saeteo_set_group_publication(true,'30000000-0000-4000-8000-000000000001'::uuid,(select group_revision from public.saeteo_settings where id=1))$q$,'owner 전체 발표');
select is((select group_lookup_enabled from public.saeteo_settings where id=1),true,'발표됨');
select is(public.saeteo_apply_division_group_batch(
  '[{"application_ref":"A-1","group_code":"2","group_name":"2조"},{"application_ref":"A-2","group_code":"1","group_name":"1조"}]'::jsonb,
  '30000000-0000-4000-8000-000000000002'::uuid,'BME',(select revision from public.saeteo_division_group_state where division_code='BME'))->>'complete','true','BME만 다시 반영');
select is((select string_agg(p.application_ref||'='||g.group_key,',' order by p.application_ref) from public.saeteo_participants p join public.saeteo_groups g on g.id=p.group_id),
  'A-1=BME:2,A-2=BME:1,B-1=HPM:1,B-2=HPM:1','HPM 배정은 BME 반영으로 지워지지 않음');
select is((select group_lookup_enabled from public.saeteo_settings where id=1),false,'다시 반영하면 발표는 닫힘(재검수 후 재발표)');

select is((select applied_at is not null from public.saeteo_division_group_state where division_code='HPM'),true,'HPM 반영 유지');
select lives_ok($q$select public.saeteo_admin_cancel_participant('30000000-0000-4000-8000-000000000002'::uuid,(select id from public.saeteo_participants where application_ref='A-2'),
  (select row_version from public.saeteo_participants where application_ref='A-2'))$q$,'BME 참가자 취소');
select is((select applied_at is null from public.saeteo_division_group_state where division_code='BME'),true,'취소한 학부(BME) 반영 무효');
select is((select applied_at is not null from public.saeteo_division_group_state where division_code='HPM'),true,'다른 학부(HPM) 반영 유지');
select is((select count(*) from public.saeteo_participants where division_code='HPM' and group_id is not null),2::bigint,'HPM 배정 유지');
select is((select group_id is null from public.saeteo_participants where application_ref='A-2'),true,'취소자 조 해제');

-- 학부 변경은 조 해제 + 두 학부 모두 무효
select lives_ok($q$select public.saeteo_admin_save_participant('30000000-0000-4000-8000-000000000002'::uuid,(select id from public.saeteo_participants where application_ref='B-1'),
  (select row_version from public.saeteo_participants where application_ref='B-1'),
  '{"application_ref":"B-1","name":"가상비일","phone_last4":"0021","department":"정책","division":"HES","application_status":"confirmed"}'::jsonb)$q$,'학부 변경 저장');
select is((select division_code||':'||coalesce(group_id::text,'none') from public.saeteo_participants where application_ref='B-1'),'HES:none','학부를 바꾸면 이전 학부 조 해제');
select is((select string_agg(division_code,',' order by division_code) from public.saeteo_division_group_state where applied_at is null and division_code <> 'BSM'),'BME,HES,HPM','이전·새 학부 반영 무효(BSM은 확정자 없어 원래 미반영)');

-- 같은 값 저장은 무효화하지 않음
select lives_ok($q$select public.saeteo_apply_division_group_batch('[{"application_ref":"B-2","group_code":"1","group_name":"1조"}]'::jsonb,
  '30000000-0000-4000-8000-000000000002'::uuid,'HPM',(select revision from public.saeteo_division_group_state where division_code='HPM'))$q$,'HPM 재반영');
select lives_ok($q$select public.saeteo_admin_save_participant('30000000-0000-4000-8000-000000000002'::uuid,(select id from public.saeteo_participants where application_ref='B-2'),
  (select row_version from public.saeteo_participants where application_ref='B-2'),
  '{"application_ref":"B-2","name":"가상비이","phone_last4":"0022","department":"보건정책관리학부 수정","division":"HPM","application_status":"confirmed"}'::jsonb)$q$,'학과 글자만 수정');
select is((select applied_at is not null from public.saeteo_division_group_state where division_code='HPM'),true,'단순 수정은 학부 반영 유지');
select is((select group_id is not null from public.saeteo_participants where application_ref='B-2'),true,'단순 수정은 조 유지');

-- 기존 전체 일괄 반영(학부 무관 CSV)도 그대로 동작: 각 행의 학부는 참가자 기준
select is((public.saeteo_apply_group_batch($j$[
  {"application_ref":"A-1","group_code":"1","group_name":"1조"},
  {"application_ref":"B-1","group_code":"1","group_name":"1조"},
  {"application_ref":"B-2","group_code":"1","group_name":"1조"}]$j$::jsonb,
  '30000000-0000-4000-8000-000000000002'::uuid,(select group_revision from public.saeteo_settings where id=1)) > 0),true,'전체 일괄 반영');
select is((select string_agg(p.application_ref||'='||g.group_key,',' order by p.application_ref) from public.saeteo_participants p join public.saeteo_groups g on g.id=p.group_id),
  'A-1=BME:1,B-1=HES:1,B-2=HPM:1','전체 반영도 학부별 조로 배정');
select lives_ok($q$select public.saeteo_set_group_publication(true,'30000000-0000-4000-8000-000000000001'::uuid,(select group_revision from public.saeteo_settings where id=1))$q$,'전체 반영 뒤 발표');
select is(public.saeteo_lookup_participant('group','가상비일','0021')#>>'{items,1,1}','1조','공개 조회: 조명');
select is(public.saeteo_lookup_participant('group','가상비일','0021')#>>'{items,0,1}','보건환경융합과학부','공개 조회: 소속 학부');
select is((select count(*) from jsonb_object_keys(public.saeteo_lookup_participant('group','가상비일','0021'))),2::bigint,'조회 응답 최소(ok·items만)');
select ok(public.saeteo_lookup_participant('group','가상비일','0021')::text !~ '(가상|HES-)','조회 응답에 이름 없음');

select throws_ok($q$select public.saeteo_apply_division_group_batch('[{"application_ref":"A-1","group_code":"1","group_name":"1조"}]'::jsonb,
  gen_random_uuid(),'BME',0)$q$,'P0001','not authorized','관리자 아닌 actor 거부');
select ok((select count(*) from public.saeteo_admin_audit where action='groups.applyDivision' and entity_type like 'group_assignment:%')>=3,'학부별 반영 감사 기록(학부 코드만)');

select * from finish();
rollback;
