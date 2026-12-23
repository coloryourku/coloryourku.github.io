-- ColorYourKU: 같은 조 구성원 보기(20261224000200) pgTAP. 빈 local DB 전용, 합성 데이터만, rollback.
begin;
set local search_path = public, extensions, pg_catalog;
do $$
begin
  if exists(select 1 from public.saeteo_participants) or exists(select 1 from public.saeteo_admins)
  then raise exception 'Use only an empty disposable local ColorYourKU DB'; end if;
end;
$$;
select no_plan();

-- 권한
select ok(not has_function_privilege('anon','public.saeteo_group_roster(text)','EXECUTE'),'anon은 명단 함수 직접 실행 불가');
select ok(not has_function_privilege('authenticated','public.saeteo_group_roster(text)','EXECUTE'),'로그인 사용자(참가자 세션 포함)도 직접 실행 불가');
select ok(not has_function_privilege('authenticated','public.saeteo_set_name_public(text,boolean)','EXECUTE'),'동의 변경도 서버만');
select ok(not has_function_privilege('anon','public.saeteo_roster_candidate(text,text,text)','EXECUTE'),'인증 대상 확인도 서버만');
select ok(has_function_privilege('service_role','public.saeteo_group_roster(text)','EXECUTE'),'서버 실행 가능');
select ok(not has_column_privilege('anon','public.saeteo_participants','email_hash','SELECT'),'anon은 이메일 해시 열 못 읽음');
select ok(has_column_privilege('anon','public.saeteo_settings','group_roster_enabled','SELECT'),'공개 스위치는 읽기 가능(조회 열림 표시용)');

insert into auth.users(id,email) values
 ('50000000-0000-4000-8000-000000000001','ros-owner@example.invalid'),
 ('50000000-0000-4000-8000-000000000002','ros-editor@example.invalid');
insert into public.saeteo_admins(user_id,display_name,role) values
 ('50000000-0000-4000-8000-000000000001','ROS owner','owner'),
 ('50000000-0000-4000-8000-000000000002','ROS editor','editor');

-- 등록: 동의(이름 공개 + 이메일 해시) / 비동의(해시 저장 안 함)
select is(public.saeteo_admin_import_participants('50000000-0000-4000-8000-000000000002'::uuid, jsonb_build_array(
  jsonb_build_object('application_ref','R-1','name','가상일','phone_last4','0001','department','가상학과','division','BME','application_status','confirmed','name_public',true,'email_hash',repeat('a',64)),
  jsonb_build_object('application_ref','R-2','name','가상이','phone_last4','0002','department','가상학과','division','BME','application_status','confirmed','name_public',true,'email_hash',repeat('b',64)),
  jsonb_build_object('application_ref','R-3','name','가상삼','phone_last4','0003','department','가상학과','division','BME','application_status','confirmed','name_public',false,'email_hash',repeat('c',64)),
  jsonb_build_object('application_ref','R-4','name','가상사','phone_last4','0004','department','가상학과','division','BME','application_status','confirmed','name_public',true,'email_hash',repeat('d',64)),
  jsonb_build_object('application_ref','R-5','name','가상오','phone_last4','0005','department','가상학과','division','BME','application_status','cancelled'),
  jsonb_build_object('application_ref','R-6','name','가상육','phone_last4','0006','department','가상학과','division','BME','application_status','confirmed','name_public',true,'email_hash',repeat('e',64))
))->>'created','6','합성 명단 등록');
select is((select email_hash from public.saeteo_participants where application_ref='R-3'),null,'비동의자는 이메일 해시 저장 안 함');
select is((select name_public from public.saeteo_participants where application_ref='R-1'),true,'동의자는 이름 공개');
select is((public.saeteo_admin_preview_participants('50000000-0000-4000-8000-000000000002'::uuid, $j$[
  {"application_ref":"X-1","name":"가상","phone_last4":"0009","department":"가상학과","application_status":"pending","name_public":"yes","email_hash":"zz"}]$j$::jsonb)->0->'errors'),
  '["개인정보 활용 동의 값 오류", "이메일 형식 오류"]'::jsonb,'동의·이메일 형식 행별 오류');
select ok((select (to_jsonb(public.saeteo_admin_save_participant('50000000-0000-4000-8000-000000000002'::uuid,
  (select id from public.saeteo_participants where application_ref='R-6'),
  (select row_version from public.saeteo_participants where application_ref='R-6'),
  '{"application_ref":"R-6","name":"가상육","phone_last4":"0006","department":"가상학과","division":"BME","application_status":"confirmed"}'::jsonb)) ? 'email_hash') = false),
  '개별 저장 응답에 이메일 해시 없음');
select is((select email_hash from public.saeteo_participants where application_ref='R-6'),repeat('e',64),'동의 키가 없으면 기존 동의·이메일 유지');

-- 조 배정: R-1,R-2,R-3,R-5(취소) → 1조, R-4 → 2조
insert into public.saeteo_groups(division_code,group_code,group_name) values ('BME','1','1조'),('BME','2','2조');
update public.saeteo_participants set group_id=(select id from public.saeteo_groups where group_code='1') where application_ref in ('R-1','R-2','R-3');
update public.saeteo_participants set group_id=(select id from public.saeteo_groups where group_code='2') where application_ref in ('R-4','R-6');

-- 발표 전: 조회·명단 불가, 스위치 못 켬
select is(public.saeteo_group_roster(repeat('a',64))->>'ok','false','발표 전 명단 불가');
select throws_ok($q$select public.saeteo_admin_set_group_roster('50000000-0000-4000-8000-000000000001'::uuid,true)$q$,'P0001','invalid: publish groups first','발표 전에는 명단 공개 ON 불가');
update public.saeteo_settings set group_batch_applied_at=now(), group_lookup_enabled=true where id=1;

-- 이름+뒷자리 조회: 학부·조·조 번호·조원 수(확정자만, 취소 제외)
select is(public.saeteo_lookup_participant('group','가상일','0001')->'items',
  '[["학부","바이오의공학부"],["조","1조"],["조 번호","1"],["조원 수","3명"]]'::jsonb,'기본 조회: 이름 없이 학부·조·번호·인원');
-- 발표 중이어도 명단 스위치 OFF면 불가
select is(public.saeteo_group_roster(repeat('a',64))->>'ok','false','명단 공개 OFF면 불가');
select is(public.saeteo_roster_candidate('가상일','0001',repeat('a',64)),false,'명단 공개 OFF면 인증번호도 안 보냄');
select throws_ok($q$select public.saeteo_admin_set_group_roster('50000000-0000-4000-8000-000000000002'::uuid,true)$q$,'P0001','not authorized','editor는 명단 공개 못 켬');
select lives_ok($q$select public.saeteo_admin_set_group_roster('50000000-0000-4000-8000-000000000001'::uuid,true)$q$,'owner 명단 공개 ON');

-- 인증번호 대상: 이름+뒷자리+이메일 해시 일치, 확정·조 배정
select is(public.saeteo_roster_candidate('가상일','0001',repeat('a',64)),true,'일치하면 대상');
select is(public.saeteo_roster_candidate('가상일','0001',repeat('b',64)),false,'다른 사람 이메일이면 아님');
select is(public.saeteo_roster_candidate('가상삼','0003',repeat('c',64)),false,'비동의자(이메일 없음)는 아님');
select is(public.saeteo_roster_candidate('가상오','0005',repeat('a',64)),false,'취소자는 아님');

-- 명단: 같은 조 확정자만, 본인 표시, 상호 공개
select is(public.saeteo_group_roster(repeat('a',64))->'members',
  '[{"me":true,"name":"가상일"},{"me":false,"name":"가상이"},{"me":false,"name":null}]'::jsonb,'본인 먼저, 공개 동의 조원 이름, 비동의 조원은 비공개');
select is((public.saeteo_group_roster(repeat('a',64))->>'member_count'),'3','조원 수(취소자 제외)');
select is((public.saeteo_group_roster(repeat('a',64))->>'division'),'바이오의공학부','소속 학부');
select ok(public.saeteo_group_roster(repeat('a',64))::text !~ '(가상사|가상오|0001|0002|R-1|R-2|가상학과|aaaa)','다른 조·취소자·연락처·신청 ID·학과·이메일 없음');
select is((select array_agg(k order by k) from jsonb_object_keys(public.saeteo_group_roster(repeat('a',64))) k),
  array['division','group_code','group_name','me_public','member_count','members','ok'],'응답 항목 고정');
-- 상호 공개: 본인이 비공개로 바꾸면 다른 조원 이름도 안 보임(본인 이름만)
select is(public.saeteo_set_name_public(repeat('b',64),false)->'members',
  '[{"me":true,"name":"가상이"},{"me":false,"name":null},{"me":false,"name":null}]'::jsonb,'비공개로 바꾸면 다른 조원 이름 안 보임');
select is(public.saeteo_group_roster(repeat('a',64))->'members',
  '[{"me":true,"name":"가상일"},{"me":false,"name":null},{"me":false,"name":null}]'::jsonb,'그 사람 이름도 다른 조원에게 비공개');
select is(public.saeteo_set_name_public(repeat('b',64),true)->'members'->1->>'name','가상일','다시 공개하면 서로 보임');
select is(public.saeteo_group_roster(repeat('f',64))->>'ok','false','등록되지 않은 이메일은 불가');

-- 조 편성 발표가 꺼지면(명단 변경 포함) 명단 공개도 자동 OFF
update public.saeteo_participants set application_status='cancelled', group_id=null where application_ref='R-2';
select is((select group_roster_enabled from public.saeteo_settings),false,'명단 변경 → 명단 공개 자동 OFF');
select is(public.saeteo_group_roster(repeat('a',64))->>'ok','false','자동 OFF 뒤 명단 불가');
select is(public.saeteo_group_roster(repeat('b',64))->>'ok','false','취소자는 명단 불가');
update public.saeteo_settings set group_roster_enabled=true where id=1;
select is((select group_roster_enabled from public.saeteo_settings),false,'발표 OFF 상태에서는 명단 공개를 직접 켜도 OFF로 유지(트리거+제약)');
select is((select count(*) from public.saeteo_admin_audit where action='groups.rosterOn'),1::bigint,'감사 기록');

select * from finish();
rollback;
