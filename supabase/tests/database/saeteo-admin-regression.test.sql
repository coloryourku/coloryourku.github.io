-- ColorYourKU v3: pgTAP 회귀 테스트. 오직 새 local Supabase 테스트 DB에서 실행.
-- 저장 위치: supabase/tests/database/saeteo-admin-regression.test.sql
-- 실행: supabase start → supabase db reset (로컬 대상 확인!) → supabase test db
-- 운영/원격 프로젝트에 절대로 실행하지 말 것. 합성 fixtures, 마지막 rollback.
begin;
set local search_path = public, extensions, pg_catalog;
do $$
begin
  if exists(select 1 from public.saeteo_participants)
     or exists(select 1 from public.saeteo_admins)
     or exists(select 1 from public.saeteo_qna_private)
  then raise exception 'Use only an empty disposable local ColorYourKU DB'; end if;
end;
$$;
select no_plan();

-- RLS 및 브라우저 직접 접근 금지
select is((select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relname::text in ('saeteo_admins','saeteo_settings','saeteo_notices',
    'saeteo_public_qa','saeteo_groups','saeteo_participants','saeteo_qna_private',
    'saeteo_admin_audit','saeteo_rate_limits') and c.relrowsecurity),9::bigint,'all nine tables have RLS');
select ok(not has_table_privilege('anon','public.saeteo_participants','SELECT'),'anon cannot read roster');
select ok(not has_table_privilege('authenticated','public.saeteo_participants','SELECT'),'regular login cannot read roster');
select ok(not has_table_privilege('anon','public.saeteo_groups','SELECT'),'anon cannot read groups');
select ok(not has_table_privilege('authenticated','public.saeteo_qna_private','SELECT'),'regular login cannot read private questions');
select ok(not has_table_privilege('anon','public.saeteo_admins','SELECT'),'anon cannot read admin allowlist');
select ok(not has_table_privilege('anon','public.saeteo_notices','INSERT'),'anon cannot write notices');
select ok(not has_table_privilege('authenticated','public.saeteo_public_qa','UPDATE'),'ordinary users cannot publish');
select ok(not has_function_privilege('anon','public.saeteo_lookup_participant(text,text,text)','EXECUTE'),'anon cannot bypass Edge gate');
select ok(not has_function_privilege('authenticated','public.saeteo_lookup_participant(text,text,text)','EXECUTE'),'ordinary login cannot bypass Edge gate');
select ok(not has_function_privilege('anon','public.saeteo_apply_group_batch(jsonb,uuid,bigint)','EXECUTE'),'anon cannot replace groups');
select ok(not has_function_privilege('authenticated','public.saeteo_set_group_publication(boolean,uuid,bigint)','EXECUTE'),'ordinary login cannot publish groups');
select ok(not has_function_privilege('anon','public.saeteo_take_rate_limit(text,text,integer,integer)','EXECUTE'),'anon cannot manipulate rate limit');
select ok(not has_table_privilege('service_role','public.saeteo_admin_audit','UPDATE'),'service role audit is append-only');
select ok(has_function_privilege('service_role','public.saeteo_lookup_participant(text,text,text)','EXECUTE'),'backend can call minimal lookup');

-- 공개 자료 격리: RLS 자체가 초안/예약 게시 차단 
insert into public.saeteo_notices(title,body,is_published,published_at)
values ('CI_ONLY_DRAFT','test',false,null),
       ('CI_ONLY_FUTURE','test',true,now()+interval '1 day'),
       ('CI_ONLY_PUBLISHED','test',true,now()-interval '1 minute');
insert into public.saeteo_public_qa(kind,question,answer,is_published,published_at)
values ('qna','CI_ONLY_PRIVATE_DRAFT','test',false,null);
set local role anon;
select is((select count(*) from public.saeteo_notices where title like 'CI_ONLY_%'),1::bigint,
  'anon sees only published notice, not draft or future');
select is((select count(*) from public.saeteo_public_qa where question='CI_ONLY_PRIVATE_DRAFT'),0::bigint,
  'anon cannot read draft public Q&A');
select throws_ok('select id from public.saeteo_participants','42501',null,'actual anon roster query denied');
reset role;

-- 합성 운영진/신청자. Auth fixture 최소 열은 local Supabase 버전에 따라 조정 가능.
insert into auth.users(id,email) values
 ('10000000-0000-4000-8000-000000000001','ci-owner@example.invalid'),
 ('10000000-0000-4000-8000-000000000002','ci-editor@example.invalid');
insert into public.saeteo_admins(user_id,display_name,role) values
 ('10000000-0000-4000-8000-000000000001','CI owner','owner'),
 ('10000000-0000-4000-8000-000000000002','CI editor','editor');
-- 20261224000000 이후 참가 확정자는 학부(division_code)가 필요하다.
insert into public.saeteo_participants(application_ref,name,phone_last4,department,application_status,division_code) values
 ('CI-001','테스트가','1111','테스트학과','confirmed','BME'),
 ('CI-002','테스트나','0007','테스트학과','confirmed','BME'),
 ('CI-003','테스트가','1111','다른 테스트학과','pending',null);

-- 개인정보와 조회
select is(public.saeteo_lookup_participant('lookup','테스트나','0007')->>'ok','false','initial lookup disabled');
update public.saeteo_settings set registration_lookup_enabled=true where id=1;
set local role service_role;
select is(public.saeteo_lookup_participant('lookup','테스트나','0007')#>>'{items,0,1}','참가 확정','leading zero lookup returns own status');
select is(public.saeteo_lookup_participant('lookup','테스트나','7')->>'ok','false','reject malformed suffix');
select is(public.saeteo_lookup_participant('lookup','테스트가','1111'),
          public.saeteo_lookup_participant('lookup','존재하지않음','2222'),'ambiguity and missing have same response');
select is((select count(*) from jsonb_object_keys(public.saeteo_lookup_participant('lookup','테스트나','0007'))),2::bigint,'minimal response has ok and items only');
select is(public.saeteo_lookup_participant('group','테스트나','0007')->>'ok','false','group not announced initially');
select ok(public.saeteo_take_rate_limit('ci-test',repeat('a',64),1,86400),'first request accepted');
select ok(not public.saeteo_take_rate_limit('ci-test',repeat('a',64),1,86400),'second request rejected atomically');
reset role;

-- 전체 조 배정. 누락/중복/오래된 revision이 반영되면 테스트 실패.
select throws_ok($q$
select public.saeteo_apply_group_batch(
 '[{"application_ref":"CI-001","group_code":"G01","group_name":"1조"}]'::jsonb,
 '10000000-0000-4000-8000-000000000001',
 (select group_revision from public.saeteo_settings where id=1))
$q$,'P0001','batch must cover every confirmed participant of the division exactly once','missing confirmed participant rejects complete batch');
select throws_ok($q$
select public.saeteo_apply_group_batch(
 '[{"application_ref":"CI-001","group_code":"G01","group_name":"1조"},{"application_ref":"CI-001","group_code":"G02","group_name":"2조"}]'::jsonb,
 '10000000-0000-4000-8000-000000000001',
 (select group_revision from public.saeteo_settings where id=1))
$q$,'P0001','duplicate application ref','duplicate application ref rejected');
select throws_ok($q$
select public.saeteo_apply_group_batch(
 '[{"application_ref":"CI-001","group_code":"G01","group_name":"1조"},{"application_ref":"CI-002","group_code":"G02","group_name":"2조"}]'::jsonb,
 '10000000-0000-4000-8000-000000000001',-1)
$q$,'P0001','stale group preview','stale preview rejected');
select is((select count(*) from public.saeteo_participants where group_id is not null),0::bigint,'failed batches made no assignments');

set local role service_role;
select lives_ok($q$
select public.saeteo_apply_group_batch(
 '[{"application_ref":"CI-001","group_code":"G01","group_name":"1조"},{"application_ref":"CI-002","group_code":"G02","group_name":"2조"}]'::jsonb,
 '10000000-0000-4000-8000-000000000001',
 (select group_revision from public.saeteo_settings where id=1))
$q$,'complete batch succeeds');
select is((select count(*) from public.saeteo_participants where application_status='confirmed' and group_id is not null),2::bigint,'all confirmed assigned');
select is((select count(*) from public.saeteo_participants where application_status<>'confirmed' and group_id is not null),0::bigint,'unconfirmed not assigned');
select is((select group_lookup_enabled from public.saeteo_settings where id=1),false,'upload does not auto-publish');
select throws_ok($q$
select public.saeteo_set_group_publication(true,'10000000-0000-4000-8000-000000000002',
 (select group_revision from public.saeteo_settings where id=1))
$q$,'P0001','not authorized','editor cannot announce');
select lives_ok($q$
select public.saeteo_set_group_publication(true,'10000000-0000-4000-8000-000000000001',
 (select group_revision from public.saeteo_settings where id=1))
$q$,'owner announces complete batch');
select is(public.saeteo_lookup_participant('group','테스트나','0007')#>>'{items,1,1}','2조','own group name');
select is((select jsonb_agg(x->>0) from jsonb_array_elements(public.saeteo_lookup_participant('group','테스트나','0007')->'items') x),
  '["학부","조","조 번호","조원 수"]'::jsonb,'group lookup returns only division, group, number and member count (no names)');
select is(public.saeteo_lookup_participant('group','테스트가','1111')->>'ok','false','duplicate input cannot reveal a group');
reset role;

-- 변경 충돌·취소·조 재발표 보호
select ok((select row_version>0 from public.saeteo_participants where application_ref='CI-002'),'assignment increases participant row version');
with changed as (
 update public.saeteo_participants set department='should not overwrite'
 where application_ref='CI-002' and row_version=-1 returning id
)
select is((select count(*) from changed),0::bigint,'stale conditional update affects zero rows');
select throws_ok($q$update public.saeteo_participants set application_status='cancelled' where application_ref='CI-002'$q$,
  '23514',null,'cannot cancel while keeping assigned group');
update public.saeteo_participants set application_status='cancelled',group_id=null where application_ref='CI-002';
select is((select group_lookup_enabled from public.saeteo_settings where id=1),false,'roster status change closes announcement');
select ok((select group_batch_applied_at is null from public.saeteo_settings where id=1),'old group batch invalidated');
select throws_ok($q$
select public.saeteo_set_group_publication(true,'10000000-0000-4000-8000-000000000001',
 (select group_revision from public.saeteo_settings where id=1))
$q$,'P0001','valid complete batch required','cannot republish invalidated snapshot');
select ok((select count(*) from public.saeteo_admin_audit where action in ('groups.applyBatch','groups.publishAll'))>=2,'successful group mutations are audited');

select * from finish();
rollback;
