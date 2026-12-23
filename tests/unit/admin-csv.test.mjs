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
  const parsed = CSV.parseCSV('신청 ID,이름,전화번호,학과,상태\nD-1, 가상학생 ,010-0000-0007,가상학과,확정\n,가상,12345678,,모름');
  const m = CSV.guessMapping(parsed.header, ['application_ref', 'name', 'phone_last4', 'phone_full', 'department', 'application_status']);
  assert.equal(m.phone_last4, -1);
  assert.equal(m.phone_full, 2);
  const { rows, issues } = CSV.participantRows(parsed, m, true);
  assert.deepEqual(rows[0], { application_ref: 'D-1', name: '가상학생', phone_last4: '0007', department: '가상학과', application_status: 'confirmed' });
  assert.equal(issues[0].length, 0);
  assert.equal(issues[1].length, 3);  // ID 없음, 학과 없음, 상태 오류
  const nfd = '가'.normalize('NFD');
  const p2 = CSV.parseCSV(`application_ref,name,phone_last4,department,application_status\nD-2,${nfd},0001,d,pending`);
  const r2 = CSV.participantRows(p2, CSV.guessMapping(p2.header, CSV.PARTICIPANT_HEADER), false);
  assert.equal(r2.rows[0].name, '가');
});

test('조 편성 CSV는 세 열만 추출', () => {
  const p = CSV.parseCSV('application_ref,name,department,group_code,group_name\nD-1,가상,학과,G01,1조');
  const rows = CSV.groupRows(p, CSV.guessMapping(p.header, CSV.GROUP_HEADER));
  assert.deepEqual(rows, [{ application_ref: 'D-1', group_code: 'G01', group_name: '1조' }]);
});

test('학부 열: 학과·학부 열이 함께 있으면 각각 매핑, 행에 division 포함', () => {
  const p = CSV.parseCSV('신청 ID,이름,뒷자리,학부,학과,상태\nD-1,가상,0007,보건정책관리학부,가상학과,확정');
  const m = CSV.guessMapping(p.header, CSV.PARTICIPANT_HEADER);
  assert.equal(m.department, 4);
  assert.equal(m.division, 3);
  const { rows } = CSV.participantRows(p, m, false);
  assert.equal(rows[0].division, '보건정책관리학부');
  assert.equal(rows[0].department, '가상학과');
});

test('조 편성 양식(학부 열 포함)을 다시 읽으면 학부도 함께 보냄', () => {
  const p = CSV.parseCSV(CSV.GROUP_TEMPLATE_HEADER.join(',') + '\nD-1,가상,가상학과,바이오의공학부,1,1조');
  const rows = CSV.groupRows(p, CSV.guessMapping(p.header, [...CSV.GROUP_HEADER, 'division']));
  assert.deepEqual(rows, [{ application_ref: 'D-1', group_code: '1', group_name: '1조', division: '바이오의공학부' }]);
});
