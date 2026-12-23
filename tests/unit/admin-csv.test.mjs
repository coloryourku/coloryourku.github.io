// node --test tests/unit/*.test.mjs  — 관리자 CSV 유틸 단위 테스트(가상 데이터).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as CSV from '../../docs/admin-csv.js';

test('RFC4180: BOM, 따옴표, 쉼표·줄바꿈 포함 셀, CRLF, 빈 줄', () => {
  const p = CSV.parseCSV('\ufeffa,b,c\r\n"x, y","he said ""hi""","line1\nline2"\r\n\r\n1,2,3');
  assert.deepEqual(p.header, ['a', 'b', 'c']);
  assert.deepEqual(p.rows, [['x, y', 'he said "hi"', 'line1\nline2'], ['1', '2', '3']]);
  assert.throws(() => CSV.parseCSV('a\n"open'), /따옴표/);
  assert.throws(() => CSV.parseCSV('\n\n'), /빈 파일/);
});

test('내보내기 수식 주입 방지', () => {
  for (const v of ['=1+1', '+SUM(A1)', '-2', '@cmd', '\tx']) assert.ok(CSV.csvCell(v).replace(/^"/, '').startsWith("'"), v);
  assert.equal(CSV.csvCell('0421'), '0421');
  assert.equal(CSV.csvCell('a,b'), '"a,b"');
  const out = CSV.toCSV(['h'], [['=x']]);
  assert.ok(out.startsWith('\ufeffh\r\n'));
  assert.ok(out.includes("'=x"));
});

test('전화번호 뒷자리: 앞자리 0 유지, 누락 추측 금지, 전체 번호에서 추출', () => {
  assert.deepEqual(CSV.phoneLast4('0007'), { value: '0007' });
  assert.match(CSV.phoneLast4('7').error, /앞자리 0/);
  assert.match(CSV.phoneLast4('12345').error, /4자리/);
  assert.deepEqual(CSV.phoneLast4('010-1234-0421', true), { value: '0421' });
  assert.ok(CSV.phoneLast4('0421', true).error);
});

test('상태 별칭과 필수 명시', () => {
  assert.equal(CSV.normStatus('참가 확정'), 'confirmed');
  assert.equal(CSV.normStatus('접수'), 'pending');
  assert.equal(CSV.normStatus('Cancelled'), 'cancelled');
  assert.equal(CSV.normStatus(''), null);
});

test('헤더 매핑과 행 정규화(NFC, 공백 제거, 오류 수집)', () => {
  const parsed = CSV.parseCSV('신청 ID,이름,전화번호,학과,상태\nD-1, 가상학생 ,010-0000-0007, 바이오의공학부 ,확정\n,가상,12345678,,모름');
  const m = CSV.guessMapping(parsed.header, ['application_ref', 'name', 'phone_last4', 'phone_full', 'department', 'application_status']);
  assert.equal(m.phone_last4, -1);
  assert.equal(m.phone_full, 2);
  const { rows, issues } = CSV.participantRows(parsed, m, true);
  // 이전 파일의 학과 열만 있어도 소속 학부로 읽고, division·department 모두 같은 학부 이름
  assert.deepEqual(rows[0], { application_ref: 'D-1', name: '가상학생', phone_last4: '0007', division: '바이오의공학부', department: '바이오의공학부', application_status: 'confirmed' });
  assert.equal(issues[0].length, 0);
  assert.equal(issues[1].length, 3);  // ID 없음, 소속 학부 없음, 상태 오류
  const nfd = '가'.normalize('NFD');
  const p2 = CSV.parseCSV(`application_ref,name,phone_last4,division,application_status\nD-2,${nfd},0001,HES,pending`);
  const r2 = CSV.participantRows(p2, CSV.guessMapping(p2.header, CSV.PARTICIPANT_HEADER), false);
  assert.equal(r2.rows[0].name, '가');
  assert.equal(r2.rows[0].division, '보건환경융합과학부'); // 코드도 허용
});

test('조 편성 CSV는 세 열만 추출', () => {
  const p = CSV.parseCSV('application_ref,name,department,group_code,group_name\nD-1,가상,학과,G01,1조');
  const rows = CSV.groupRows(p, CSV.guessMapping(p.header, CSV.GROUP_HEADER));
  assert.deepEqual(rows, [{ application_ref: 'D-1', group_code: 'G01', group_name: '1조' }]);
});

test('소속 학부 통합: 학부·학과 열이 함께 있으면 같을 때만 통과, 다르면 덮어쓰지 않고 오류', () => {
  const fields = ['application_ref', 'name', 'phone_last4', 'division', 'department', 'application_status'];
  const p = CSV.parseCSV('신청 ID,이름,뒷자리,학부,학과,상태\n'
    + 'D-1,가상일,0001,보건정책관리학부,보건정책관리학부,확정\n'   // 같음
    + 'D-2,가상이,0002,보건정책관리학부,가상학과,확정\n'           // 학과가 4개 학부가 아님 → 오류
    + 'D-3,가상삼,0003,바이오의공학부,보건환경융합과학부,확정\n'   // 다름 → 오류
    + 'D-4,가상사,0004,,바이오시스템의과학부,접수\n'               // 학부 비고 학과만 → 그 값
    + 'D-5,가상오,0005,보건 환경융합과학부,,접수\n'                // 공백 무시
    + 'D-6,가상육,0006,간호학부,,접수\n'                           // 4개가 아님 → 오류
    + 'D-7,가상칠,0007,,,접수');                                    // 없음 → 오류
  const m = CSV.guessMapping(p.header, fields);
  assert.deepEqual([m.division, m.department], [3, 4]);
  const { rows, issues } = CSV.participantRows(p, m, false);
  assert.deepEqual(rows.map(r => r.division), ['보건정책관리학부', '', '', '바이오시스템의과학부', '보건환경융합과학부', '', '']);
  assert.ok(rows.every(r => r.division === r.department));
  assert.deepEqual(issues.map(i => i.length), [0, 1, 1, 0, 0, 1, 1]);
  assert.match(issues[1][0], /학부\(보건정책관리학부\)와 학과\(가상학과\) 값이 다릅니다/);
  assert.match(issues[2][0], /값이 다릅니다/);
  assert.match(issues[5][0], /4|중 하나/);
  assert.match(issues[6][0], /소속 학부 없음/);
});

test('소속 학부 열 이름: 학부·학과·소속·소속 학부 모두 같은 항목으로 매핑', () => {
  const fields = ['application_ref', 'name', 'phone_last4', 'division', 'department', 'application_status'];
  for (const h of ['소속 학부', '소속학부', '학부', '소속', '학부명', 'division']) {
    const m = CSV.guessMapping(['이름', '뒷자리', h], fields);
    assert.equal(m.division, 2, h);
  }
  const m = CSV.guessMapping(['이름', '뒷자리', '학과'], fields);
  assert.deepEqual([m.division, m.department], [-1, 2]);
  const { rows, issues } = CSV.participantRows({ header: ['이름', '뒷자리', '학과'], rows: [['가상', '0001', '바이오의공학부']] }, m, false, { defaultStatus: 'pending', genRefs: ['X-1'] });
  assert.equal(rows[0].division, '바이오의공학부');
  assert.deepEqual(issues[0], []);
  assert.equal(CSV.divisionCode(' 바이오시스템의 과학부 '), 'BSM');
  assert.equal(CSV.divisionCode('bme'), 'BME');
  assert.equal(CSV.divisionCode('보건과학대학'), null);
});

test('조 편성 양식(소속 학부 열 포함)을 다시 읽으면 학부도 함께 보냄, 이전 양식(학과 열)도 호환', () => {
  assert.deepEqual(CSV.GROUP_TEMPLATE_HEADER, ['application_ref', 'name', 'division', 'group_code', 'group_name']);
  const old = CSV.parseCSV('application_ref,name,department,division,group_code,group_name\nD-1,가상,가상학과,바이오의공학부,1,1조');
  assert.deepEqual(CSV.groupRows(old, CSV.guessMapping(old.header, [...CSV.GROUP_HEADER, 'division'])),
    [{ application_ref: 'D-1', group_code: '1', group_name: '1조', division: '바이오의공학부' }]);
  const p = CSV.parseCSV(CSV.GROUP_TEMPLATE_HEADER.join(',') + '\nD-1,가상,바이오의공학부,1,1조');
  const rows = CSV.groupRows(p, CSV.guessMapping(p.header, [...CSV.GROUP_HEADER, 'division']));
  assert.deepEqual(rows, [{ application_ref: 'D-1', group_code: '1', group_name: '1조', division: '바이오의공학부' }]);
});

test('Excel 양식 머리글을 그대로 인식(소속 학부 한 열, 신청 ID 비면 생성 ID)', () => {
  assert.deepEqual(CSV.PARTICIPANT_XLSX_HEADER.slice(0, 5), ['신청 ID(비우면 자동)', '소속 학부', '이름', '전화번호 뒷자리', '신청 상태']);
  assert.ok(!CSV.PARTICIPANT_XLSX_HEADER.includes('학과'));
  const p = { header: CSV.PARTICIPANT_XLSX_HEADER, rows: [['', '바이오의공학부', '가상', '0007', '참가 확정']] };
  const fields = ['application_ref', 'division', 'name', 'phone_last4', 'phone_full', 'department', 'application_status'];
  const m = CSV.guessMapping(p.header, fields);
  assert.deepEqual([m.application_ref, m.division, m.name, m.phone_last4, m.department, m.application_status], [0, 1, 2, 3, -1, 4]);
  const { rows, issues } = CSV.participantRows(p, m, false, { genRefs: ['XL-00aa'] });
  assert.deepEqual(rows[0], { application_ref: 'XL-00aa', name: '가상', phone_last4: '0007', division: '바이오의공학부', department: '바이오의공학부', application_status: 'confirmed' });
  assert.deepEqual(issues[0], []);
});

test('구글 폼 응답 시트: 긴 질문 머리글, 상태 열 없음 → 기본 상태', () => {
  const p = { header: ['타임스탬프', '이름을 입력해 주세요', '휴대전화 번호를 적어 주세요', '소속 학부를 골라 주세요'], rows: [['46380.5', '가상', '1012340007', '보건정책관리학부']] };
  const fields = ['application_ref', 'division', 'name', 'phone_last4', 'phone_full', 'department', 'application_status'];
  const m = CSV.guessMapping(p.header, fields);
  assert.deepEqual([m.name, m.phone_full, m.division, m.application_status], [1, 2, 3, -1]);
  const { rows, issues } = CSV.participantRows(p, m, true, { defaultStatus: 'pending', genRefs: ['XL-1'] });
  assert.equal(rows[0].phone_last4, '0007'); // 숫자 칸(앞 0 빠짐)이라도 전체 번호의 끝 4자리는 정확
  assert.equal(rows[0].application_status, 'pending');
  assert.deepEqual(issues[0], []);
});

test('Excel 숫자 칸의 뒷자리(앞자리 0 사라짐)는 추측하지 않고 안내와 함께 오류', () => {
  const p = { header: ['이름', '전화번호 뒷자리', '학부', '상태'], rows: [['가상', '7', '바이오의공학부', '접수']], numeric: new Set(['0,1']) };
  const m = CSV.guessMapping(p.header, ['name', 'phone_last4', 'division', 'department', 'application_status']);
  const { rows, issues } = CSV.participantRows(p, m, false, { genRefs: ['XL-1'] });
  assert.equal(rows[0].phone_last4, '');
  assert.match(issues[0].join(), /텍스트/);
});

test('상태 열을 지정했는데 빈 칸이면 기본 상태로 채우지 않음', () => {
  const p = { header: ['신청 ID', '이름', '뒷자리', '학부', '상태'], rows: [['A-1', '가상', '0007', '바이오의공학부', '']] };
  const m = CSV.guessMapping(p.header, ['application_ref', 'name', 'phone_last4', 'division', 'department', 'application_status']);
  const { issues } = CSV.participantRows(p, m, false, { defaultStatus: 'pending' });
  assert.match(issues[0].join(), /신청 상태/);
});

test('개인정보 활용 동의 열: 거부만 비공개, 동의·빈 칸은 공개(이메일 포함), 동의 열 없으면 동의 정보 안 보냄', () => {
  const H = ['신청 ID', '이름', '뒷자리', '학부', '상태', '이메일 주소', '개인정보 수집 및 이용에 동의하십니까?'];
  const p = { header: H, rows: [
    ['A-1', '가상일', '0001', '바이오의공학부', '접수', 'a@example.invalid', '동의합니다'],
    ['A-2', '가상이', '0002', '바이오의공학부', '접수', 'b@example.invalid', '동의하지 않습니다'],
    ['A-3', '가상삼', '0003', '바이오의공학부', '접수', 'c@example.invalid', ''],
    ['A-4', '가상사', '0004', '바이오의공학부', '접수', 'not-email', '동의'],
  ] };
  const fields = ['application_ref', 'name', 'phone_last4', 'division', 'department', 'application_status', 'email', 'consent'];
  const m = CSV.guessMapping(p.header, fields);
  assert.deepEqual([m.email, m.consent], [5, 6]);
  const { rows, issues } = CSV.participantRows(p, m, false);
  assert.deepEqual(rows.map(r => [r.name_public, r.email]), [[true, 'a@example.invalid'], [false, undefined], [true, 'c@example.invalid'], [true, 'not-email']]);
  assert.match(issues[3].join(), /이메일 형식/);
  const noConsent = CSV.participantRows(p, { ...m, consent: -1 }, false).rows[0];
  assert.equal('name_public' in noConsent, false);
  assert.equal('email' in noConsent, false);
  for (const no of ['비동의', '미동의', '동의 안 함', '아니오', 'No']) assert.equal(CSV.consentAnswer(no), false, no);
  for (const yes of ['동의', '예', '동의합니다', '']) assert.equal(CSV.consentAnswer(yes), true, yes);
});
