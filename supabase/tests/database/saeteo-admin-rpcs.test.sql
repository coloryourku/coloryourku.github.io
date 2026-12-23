-- ColorYourKU: 관리자 RPC(20261223000100) pgTAP 회귀 테스트. 오직 빈 local Supabase DB 전용.
-- 합성 데이터만 사용하고 마지막에 rollback. 운영/원격 DB에서 실행 금지.
begin;
set local search_path = public, extensions, pg_catalog;
do $$
begin
  if exists(select 1 from public.saeteo_participants) or exists(select 1 from public.saeteo_admins)
     or exists(select 1 from public.saeteo_qna_private)
  then raise exception 'Use only an empty disposable local ColorYourKU DB'; end if;
end;
$$;
select no_plan();

-- 권한: 신규 함수는 anon/authenticated 실행 불가, service_role만.
select is((
  select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname like 'saeteo\_%'
    and (has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE'))
),0::bigint,'no saeteo function is executable by anon/authenticated');
select ok(has_function_privilege('service_role','public.saeteo_admin_save_participant(uuid,uuid,bigint,jsonb)','EXECUTE'),'service role can call admin RPC');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname like 'saeteo\_%' and p.prosecdef),0::bigint,'no SECURITY DEFINER functions');

insert into auth.users(id,email) values
 ('20000000-0000-4000-8000-000000000001','rpc-owner@example.invalid'),
 ('20000000-0000-4000-8000-000000000002','rpc-editor@example.invalid'),
 ('20000000-0000-4000-8000-000000000003','rpc-disabled@example.invalid'),
 ('20000000-0000-4000-8000-000000000004','rpc-nobody@example.invalid');
insert into public.saeteo_admins(user_id,display_name,role,active) values
 ('20000000-0000-4000-8000-000000000001','RPC owner','owner',true),
 ('20000000-0000-4000-8000-000000000002','RPC editor','editor',true),
 ('20000000-0000-4000-8000-000000000003','RPC disabled','editor',false);

set local role service_role;

-- 권한 검증
select is(public.saeteo_require_admin('20000000-0000-4000-8000-000000000002'),'editor','editor recognized');
select throws_ok($q$select public.saeteo_require_admin('20000000-0000-4000-8000-000000000003')$q$,'P0001','not authorized','disabled admin rejected');
select throws_ok($q$select public.saeteo_require_admin('20000000-0000-4000-8000-000000000004')$q$,'P0001','not authorized','non-admin rejected');
select throws_ok($q$select public.saeteo_admin_dashboard(null)$q$,'P0001','not authorized','null actor rejected');
select throws_ok($q$select public.saeteo_admin_update_settings('20000000-0000-4000-8000-000000000002',true,true)$q$,
  'P0001','not authorized','editor cannot change settings');
select lives_ok($q$select public.saeteo_admin_update_settings('20000000-0000-4000-8000-000000000001',true,false)$q$,'owner changes settings');
select is((select registration_lookup_enabled from public.saeteo_settings where id=1),true,'settings updated');

-- 공지: 생성/중복 클릭/낙관적 동시성/발행/삭제
select lives_ok($q$select public.saeteo_admin_save_notice('20000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000001',null,
  '{"title":"RPC 공지","body":"본문","is_published":false}'::jsonb)$q$,'editor creates draft notice');
select throws_ok($q$select public.saeteo_admin_save_notice('20000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000001',null,
  '{"title":"RPC 공지","body":"본문"}'::jsonb)$q$,'P0001','conflict: already exists','double-click create rejected');
select lives_ok($q$select public.saeteo_admin_save_notice('20000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000001',0,
  '{"title":"RPC 공지 수정","body":"본문","is_published":true}'::jsonb)$q$,'update with current version');
select throws_ok($q$select public.saeteo_admin_save_notice('20000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000001',0,
  '{"title":"덮어쓰기","body":"본문"}'::jsonb)$q$,'P0001','conflict: notice changed','stale version update rejected');
select is((select title from public.saeteo_notices where id='30000000-0000-4000-8000-000000000001'),'RPC 공지 수정','stale write did not overwrite');
select ok((select published_at is not null from public.saeteo_notices where id='30000000-0000-4000-8000-000000000001'),'publish sets published_at');
select throws_ok($q$select public.saeteo_admin_save_notice('20000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000002',null,
  '{"title":"홈","body":"본문","show_home":true}'::jsonb)$q$,'23514',null,'show_home requires home summary');
select lives_ok($q$select public.saeteo_admin_set_published('20000000-0000-4000-8000-000000000002','notice','30000000-0000-4000-8000-000000000001',1,false)$q$,'unpublish');
select throws_ok($q$select public.saeteo_admin_delete_content('20000000-0000-4000-8000-000000000002','notice','30000000-0000-4000-8000-000000000001',1)$q$,
  'P0001','conflict: content changed or deleted','delete with stale version rejected');
select lives_ok($q$select public.saeteo_admin_delete_content('20000000-0000-4000-8000-000000000002','notice','30000000-0000-4000-8000-000000000001',2)$q$,'delete with current version');
select is((select count(*) from public.saeteo_admin_audit where entity_id='30000000-0000-4000-8000-000000000001'),4::bigint,'notice mutations audited in same transaction');

-- FAQ
select lives_ok($q$select public.saeteo_admin_save_public_qa('20000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000003',null,
  '{"kind":"faq","category":"기타","question":"RPC FAQ?","answer":"답","sort_order":5,"is_published":true}'::jsonb)$q$,'create published FAQ');
select throws_ok($q$select public.saeteo_admin_save_public_qa('20000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000004',null,
  '{"kind":"bad","question":"q","answer":"a"}'::jsonb)$q$,'23514',null,'invalid kind rejected');

-- 명단: 개별 저장/앞자리 0/NFC 정규화/동명이인 허용
select lives_ok($q$select public.saeteo_admin_save_participant('20000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000001',null,
  '{"application_ref":"RPC-001","name":" 테스트하나 ","phone_last4":"0042","department":"바이오의공학부","application_status":"confirmed"}'::jsonb)$q$,'create participant');
select is((select name||'/'||phone_last4 from public.saeteo_participants where application_ref='RPC-001'),'테스트하나/0042','name trimmed and leading zero kept');
select throws_ok($q$select public.saeteo_admin_save_participant('20000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000009',null,
  '{"application_ref":"RPC-009","name":"x","phone_last4":"42","department":"d","application_status":"pending"}'::jsonb)$q$,
  'P0001',null,'malformed phone rejected');
select throws_ok($q$select public.saeteo_admin_save_participant('20000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000009',null,
  '{"application_ref":"RPC-001","name":"x","phone_last4":"4242","department":"d","application_status":"pending"}'::jsonb)$q$,
  'P0001','conflict: duplicate application ref or id','duplicate application ref rejected');

-- CSV 미리보기/등록
select is(jsonb_path_query_array(public.saeteo_admin_preview_participants('20000000-0000-4000-8000-000000000002',$j$[
  {"application_ref":"RPC-001","name":"테스트하나","phone_last4":"0042","department":"바이오의공학부","application_status":"confirmed"},
  {"application_ref":"RPC-002","name":"테스트둘","phone_last4":"0007","department":"바이오의공학부","application_status":"confirmed"},
  {"application_ref":"RPC-003","name":"테스트하나","phone_last4":"0042","department":"다른학과","application_status":"pending"},
  {"application_ref":"RPC-004","name":"테스트넷","phone_last4":"12","department":"테스트학과","application_status":"pending"},
  {"application_ref":"RPC-005","name":"테스트다섯","phone_last4":"5555","department":"테스트학과","application_status":""}
]$j$::jsonb),'$[*].result'),'["unchanged","new","new","error","error"]'::jsonb,'preview classifies rows');
select is(public.saeteo_admin_preview_participants('20000000-0000-4000-8000-000000000002',$j$[
  {"application_ref":"RPC-003","name":"테스트하나","phone_last4":"0042","department":"다른학과","application_status":"pending"}
]$j$::jsonb)->0->>'warning','같은 이름+뒷자리 존재(동명이인 가능, 자동 병합 안 함)','same name+suffix warns, not merged');
select throws_ok($q$select public.saeteo_admin_import_participants('20000000-0000-4000-8000-000000000002',$j$[
  {"application_ref":"RPC-002","name":"테스트둘","phone_last4":"0007","department":"바이오의공학부","application_status":"confirmed"},
  {"application_ref":"RPC-004","name":"테스트넷","phone_last4":"12","department":"테스트학과","application_status":"pending"}
]$j$::jsonb)$q$,'P0001','invalid import: fix error rows first','import with an error row rejected');
select is((select count(*) from public.saeteo_participants where application_ref='RPC-002'),0::bigint,'rejected import wrote nothing');
select throws_ok($q$select public.saeteo_admin_import_participants('20000000-0000-4000-8000-000000000002',$j$[
  {"application_ref":"RPC-002","name":"테스트둘","phone_last4":"0007","department":"바이오의공학부","application_status":"confirmed"},
  {"application_ref":"RPC-001","name":"테스트하나","phone_last4":"0042","department":"바이오의공학부","application_status":"confirmed","division":"BME","expected_row_version":99}
]$j$::jsonb)$q$,'P0001','conflict: row 2 changed since preview','stale existing row rejects whole import');
select is((select count(*) from public.saeteo_participants where application_ref='RPC-002'),0::bigint,'stale import rolled back fully');
select is(public.saeteo_admin_import_participants('20000000-0000-4000-8000-000000000002',$j$[
  {"application_ref":"RPC-002","name":"테스트둘","phone_last4":"0007","department":"바이오의공학부","application_status":"confirmed"},
  {"application_ref":"RPC-003","name":"테스트하나","phone_last4":"0042","department":"다른학과","application_status":"pending"},
  {"application_ref":"RPC-001","name":"테스트하나","phone_last4":"0042","department":"바이오의공학부","application_status":"confirmed","expected_row_version":0}
]$j$::jsonb),'{"created":2,"updated":0,"unchanged":1}'::jsonb,'valid import commits atomically');

-- 조 편성 미리보기와 스냅샷 보호
select is(jsonb_array_length(public.saeteo_admin_preview_group_batch('20000000-0000-4000-8000-000000000002',$j$[
  {"application_ref":"RPC-001","group_code":"G01","group_name":"1조"},
  {"application_ref":"RPC-003","group_code":"G01","group_name":"일조"},
  {"application_ref":"NOPE","group_code":"G02","group_name":""}
]$j$::jsonb)->'errors'),2,'group preview flags pending (no division) and unknown id/empty name; name consistency is per division');
select is(public.saeteo_admin_preview_group_batch('20000000-0000-4000-8000-000000000002',
  '[{"application_ref":"RPC-001","group_code":"G01","group_name":"1조"}]'::jsonb)->'missing_confirmed_refs','["RPC-002"]'::jsonb,'missing confirmed refs listed');
select lives_ok($q$select public.saeteo_apply_group_batch($j$[
  {"application_ref":"RPC-001","group_code":"G01","group_name":"1조"},
  {"application_ref":"RPC-002","group_code":"G02","group_name":"2조"}]$j$::jsonb,
  '20000000-0000-4000-8000-000000000002',(select group_revision from public.saeteo_settings where id=1))$q$,'editor applies full batch');
select ok((select group_batch_applied_at is not null from public.saeteo_settings where id=1),'batch applied');

-- 이름/학과만 수정 → 스냅샷 유지. 상태 변경 → 무효화 + 조 해제.
select lives_ok($q$select public.saeteo_admin_save_participant('20000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000001',
  (select row_version from public.saeteo_participants where application_ref='RPC-001'),
  '{"application_ref":"RPC-001","name":"테스트하나","phone_last4":"0042","department":"교정학과","application_status":"confirmed","division":"바이오의공학부"}'::jsonb)$q$,'correct department');
select ok((select group_batch_applied_at is not null from public.saeteo_settings where id=1),'simple correction keeps group snapshot');
select ok((select group_id is not null from public.saeteo_participants where application_ref='RPC-001'),'simple correction keeps group');
select lives_ok($q$select public.saeteo_admin_save_participant('20000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000001',
  (select row_version from public.saeteo_participants where application_ref='RPC-001'),
  '{"application_ref":"RPC-001","name":"테스트하나","phone_last4":"0042","department":"교정학과","application_status":"pending"}'::jsonb)$q$,'status to pending');
select ok((select group_id is null from public.saeteo_participants where application_ref='RPC-001'),'unconfirmed loses group in same mutation');
select ok((select group_batch_applied_at is null and not group_lookup_enabled from public.saeteo_settings where id=1),'status change invalidates snapshot');
select lives_ok($q$select public.saeteo_admin_cancel_participant('20000000-0000-4000-8000-000000000002',
  (select id from public.saeteo_participants where application_ref='RPC-002'),
  (select row_version from public.saeteo_participants where application_ref='RPC-002'))$q$,'cancel assigned participant');
select is((select application_status||':'||coalesce(group_id::text,'none') from public.saeteo_participants where application_ref='RPC-002'),'cancelled:none','cancel clears group');
select throws_ok($q$select public.saeteo_admin_cancel_participant('20000000-0000-4000-8000-000000000002',
  (select id from public.saeteo_participants where application_ref='RPC-002'),0)$q$,'P0001','conflict: participant changed','stale cancel rejected');

-- 익명 문의
update public.saeteo_settings set qna_submission_enabled=false where id=1;
select is(public.saeteo_submit_question(repeat('b',64),'기타','질문'),false,'submission closed returns false');
update public.saeteo_settings set qna_submission_enabled=true where id=1;
select is(public.saeteo_submit_question(repeat('c',64),'기타','테스트 질문입니다'),true,'submission open accepted');
select is(public.saeteo_question_result(repeat('c',64))->>'status','pending','ticket hash finds own question');
select is(public.saeteo_question_result(repeat('d',64)),public.saeteo_question_result('not-a-hash'),'unknown and malformed tickets same response');
select ok(not (public.saeteo_question_result(repeat('c',64)) ? 'ticket_hash'),'result excludes ticket hash');
select lives_ok($q$select public.saeteo_admin_answer_question('20000000-0000-4000-8000-000000000002',
  (select id from public.saeteo_qna_private where ticket_hash=repeat('c',64)),0,'운영진 답변')$q$,'answer question');
select is(public.saeteo_question_result(repeat('c',64))->>'answer','운영진 답변','answer visible by ticket');
update public.saeteo_settings set qna_submission_enabled=false where id=1;
select is(public.saeteo_question_result(repeat('c',64))->>'status','answered','result available after submission closes');
select throws_ok($q$select public.saeteo_admin_publish_question_public('20000000-0000-4000-8000-000000000002',
  (select id from public.saeteo_qna_private where ticket_hash=repeat('c',64)),1,'30000000-0000-4000-8000-000000000005',
  '기타','테스트 질문입니다','답',true)$q$,'P0001','invalid public text (write a separate public version)','original text cannot be auto-published');
select lives_ok($q$select public.saeteo_admin_publish_question_public('20000000-0000-4000-8000-000000000002',
  (select id from public.saeteo_qna_private where ticket_hash=repeat('c',64)),1,'30000000-0000-4000-8000-000000000005',
  '기타','공개용으로 다시 쓴 질문','공개용 답변',true)$q$,'separately written public Q&A');
select is((select question from public.saeteo_qna_private where ticket_hash=repeat('c',64)),'테스트 질문입니다','private original unchanged');

-- 운영진 계정
select throws_ok($q$select public.saeteo_admin_save_admin('20000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000004','x','editor',true)$q$,
  'P0001','not authorized','editor cannot manage admins');
select throws_ok($q$select public.saeteo_admin_save_admin('20000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','RPC owner','editor',true)$q$,
  'P0001','last owner: at least one active owner is required','last owner cannot be demoted');
select throws_ok($q$select public.saeteo_admin_save_admin('20000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-0000000000ff','x','editor',true)$q$,
  'P0001','not found: auth user','unknown auth user rejected');
select lives_ok($q$select public.saeteo_admin_save_admin('20000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000004','신규 editor','editor',true)$q$,'owner adds editor');
select throws_ok($q$select public.saeteo_admin_log_export('20000000-0000-4000-8000-000000000002','participants.export',1)$q$,'P0001','not authorized','editor export not allowed');

reset role;
select is((select count(*) from public.saeteo_admin_audit a where a.action not similar to '[a-zA-Z]+\.[a-zA-Z]+'),0::bigint,'audit actions are codes only');

select * from finish();
rollback;
