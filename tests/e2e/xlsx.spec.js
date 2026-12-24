// Excel(.xlsx) 읽기·쓰기 모듈 브라우저 테스트(가상 데이터, 디스크 파일 없음).
// Excel·Google 스프레드시트가 만드는 형태(deflate 압축, 공유 문자열, 서식 섞인 글자, 숫자 칸, 빈 칸 건너뜀, 숨긴 시트)를 메모리에서 만들어 읽는다.
import { test, expect } from '@playwright/test';
import { zip } from './xlsx-fixture.js';

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
function sheetsLike() {
  return [
    ['[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ['xl/workbook.xml', `<workbook ${NS}><sheets><sheet name="숨김" sheetId="2" state="hidden" r:id="rId2"/><sheet name="설문지 응답 시트1" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="x" Target="/xl/worksheets/sheet2.xml"/></Relationships>'],
    ['xl/sharedStrings.xml', `<sst ${NS}><si><t>타임스탬프</t></si><si><t>이름</t></si><si><t>전화번호</t></si><si><t>학부</t></si><si><t>전화번호 뒷자리</t></si>`
      + '<si><r><t>가상</t></r><r><rPr><b/></rPr><t>학생</t></r><rPh><t>かそう</t></rPh></si><si><t xml:space="preserve"> 보건정책관리학부 </t></si><si><t>0042</t></si></sst>'],
    ['xl/worksheets/sheet1.xml', `<worksheet ${NS}><sheetData>`
      + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c></row>'
      + '<row r="2"><c r="A2"><v>46380.523611111</v></c><c r="B2" t="s"><v>5</v></c><c r="C2"><v>1012340007</v></c><c r="D2" t="s"><v>6</v></c><c r="E2"><v>7</v></c></row>'
      + '<row r="3"/>'
      + '<row r="5"><c r="B5" t="inlineStr"><is><t>가상둘</t></is></c><c r="C5" t="str"><v>010-5555-0100</v></c><c r="E5" t="s"><v>7</v></c><c r="F5" t="b"><v>1</v></c></row>'
      + '</sheetData></worksheet>'],
    ['xl/worksheets/sheet2.xml', `<worksheet ${NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>숨김</t></is></c></row></sheetData></worksheet>`],
  ];
}

test.beforeEach(async ({ page }) => { await page.goto('/'); });
const run = (page, fn, arg) => page.evaluate(async ([src, a]) => {
  const X = await import('/admin-xlsx.js');
  // eslint-disable-next-line no-new-func
  return await (new Function('X', 'a', `return (${src})(X, a);`))(X, a);
}, [fn.toString(), arg]);

test('Google 스프레드시트·Excel 형태(.xlsx) 읽기: 한글, 서식 글자, 숫자 칸 표시, 빈 행·숨긴 시트 건너뜀', async ({ page }) => {
  const b64 = zip(sheetsLike()).toString('base64');
  const r = await run(page, async (X, b) => {
    const bytes = Uint8Array.from(atob(b), c => c.charCodeAt(0));
    const x = await X.readXlsx(bytes.buffer);
    return { ...x, numeric: [...x.numeric].sort() };
  }, b64);
  expect(r.sheet).toBe('설문지 응답 시트1');
  expect(r.sheets).toEqual(['숨김', '설문지 응답 시트1']);
  expect(r.header).toEqual(['타임스탬프', '이름', '전화번호', '학부', '전화번호 뒷자리', '']);
  expect(r.rows).toEqual([
    ['46380.523611111', '가상학생', '1012340007', ' 보건정책관리학부 ', '7', ''],
    ['', '가상둘', '010-5555-0100', '', '0042', 'TRUE'],
  ]);
  expect(r.rowNumbers).toEqual([2, 5]);
  expect(r.numeric).toEqual(['0,0', '0,2', '0,4']); // 뒷자리 7 = 숫자 칸(앞자리 0 사라짐) → 화면에서 오류 안내
});

test('양식 쓰기 → 다시 읽기: 0007·한글 유지, 수식 주입 방지, 선택 목록 포함', async ({ page }) => {
  const r = await run(page, async (X) => {
    const blob = X.writeXlsx({ sheetName: '신청명단', header: ['신청 ID(비우면 자동)', '학부', '이름', '전화번호 뒷자리', '학과', '신청 상태'],
      rows: [['', '바이오의공학부', '=HYPERLINK("x")', '0007', '가상<학과>&', '참가 확정']], blankRows: 5,
      columns: [{}, { list: ['바이오의공학부', '보건정책관리학부'] }, {}, {}, {}, { list: ['접수', '참가 확정', '취소'] }] });
    const buf = await blob.arrayBuffer();
    const x = await X.readXlsx(buf);
    const text = new TextDecoder().decode(new Uint8Array(buf));
    return { header: x.header, rows: x.rows, numeric: x.numeric.size, type: blob.type, hasList: text.includes('<dataValidation type="list"'), textFmt: text.includes('numFmtId="49"') };
  });
  expect(r.header[3]).toBe('전화번호 뒷자리');
  expect(r.rows).toEqual([['', '바이오의공학부', "'=HYPERLINK(\"x\")", '0007', '가상<학과>&', '참가 확정']]);
  expect(r.numeric).toBe(0);
  expect(r.hasList && r.textFmt).toBe(true);
  expect(r.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
});

test('잘못된 파일은 읽지 않고 이유를 알려 줌(예전 xls, 암호, 압축 폭탄, 손상)', async ({ page }) => {
  const files = {
    xls: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]).toString('base64'),
    enc: zip(sheetsLike(), { encrypt: true }).toString('base64'),
    bomb: zip(sheetsLike(), { lie: 'xl/worksheets/sheet1.xml' }).toString('base64'),
    broken: zip(sheetsLike()).subarray(0, 200).toString('base64'),
  };
  const r = await run(page, async (X, f) => {
    const out = {};
    for (const [k, b] of Object.entries(f)) {
      try { await X.readXlsx(Uint8Array.from(atob(b), c => c.charCodeAt(0)).buffer); out[k] = 'ok'; } catch (e) { out[k] = e.message; }
    }
    return out;
  }, files);
  expect(r.xls).toContain('.xlsx');
  expect(r.enc).toContain('암호');
  expect(r.bomb).toContain('너무 큽니다');
  expect(r.broken).toMatch(/손상|올바르지/);
});
