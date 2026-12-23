// ColorYourKU 관리자 Excel(.xlsx) 읽기·쓰기 (브라우저 전용, 외부 라이브러리 없음).
// - 읽기: zip(중앙 디렉터리) → 압축 해제(DecompressionStream 'deflate-raw') → XML(DOMParser)
//   첫 번째 시트(또는 지정 시트)의 셀 값만 문자열로 읽는다. 수식은 계산된 값만 쓰고 수식 자체는 실행·전달하지 않는다.
//   숫자 셀은 numeric으로 표시해, 전화번호 뒷자리 앞자리 0이 사라진 경우를 추측하지 않고 오류로 돌려보낸다.
// - 쓰기: 신청 명단 양식(머리행 + 학부·상태 선택 목록 + 전화번호 열 텍스트 서식). 압축 없이(STORE) 만든다.
// - 제한: 파일 5MB, 압축 해제 합계 40MB, 행 5,000, 열 60. 넘으면 읽지 않는다(압축 폭탄 방지).
// 파일 내용은 브라우저 메모리에서만 다루고 저장소·로그에 남기지 않는다.

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_UNZIPPED = 40 * 1024 * 1024;
const MAX_ROWS = 5000;
const MAX_COLS = 60;
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8');

/* ───────── zip 읽기 ───────── */
function u16(b, o) { return b[o] | (b[o + 1] << 8); }
function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

function centralDirectory(b) {
  // End of central directory: 뒤에서부터 서명 0x06054b50 탐색(주석 최대 64KB)
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (u32(b, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Excel(.xlsx) 파일이 아니거나 손상되었습니다.');
  const count = u16(b, eocd + 10), size = u32(b, eocd + 12), offset = u32(b, eocd + 16);
  if (offset + size > b.length || count > 2000) throw new Error('Excel 파일 구조가 올바르지 않습니다.');
  const entries = new Map();
  let p = offset;
  for (let n = 0; n < count; n++) {
    if (u32(b, p) !== 0x02014b50) throw new Error('Excel 파일 구조가 올바르지 않습니다.');
    const flags = u16(b, p + 8), method = u16(b, p + 10), csize = u32(b, p + 20), usize = u32(b, p + 24);
    const nlen = u16(b, p + 28), xlen = u16(b, p + 30), clen = u16(b, p + 32), local = u32(b, p + 42);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nlen));
    if (flags & 1) throw new Error('암호가 걸린 Excel 파일은 읽을 수 없습니다. 암호를 해제한 뒤 저장해 주세요.');
    entries.set(name, { method, csize, usize, local });
    p += 46 + nlen + xlen + clen;
  }
  return entries;
}

async function inflateRaw(data, limit) {
  if (typeof DecompressionStream === 'undefined') throw new Error('이 브라우저는 Excel 파일을 읽을 수 없습니다. 최신 크롬·사파리를 쓰거나 CSV로 저장해 올려 주세요.');
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const parts = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) { await reader.cancel(); throw new Error('Excel 파일 내용이 너무 큽니다.'); }
    parts.push(value);
  }
  const out = new Uint8Array(total); let o = 0;
  for (const part of parts) { out.set(part, o); o += part.length; }
  return out;
}

async function unzip(bytes, wanted) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dir = centralDirectory(b);
  const files = {}; let budget = MAX_UNZIPPED;
  for (const name of wanted) {
    const e = dir.get(name);
    if (!e) continue;
    if (e.usize > budget) throw new Error('Excel 파일 내용이 너무 큽니다.');
    if (u32(b, e.local) !== 0x04034b50) throw new Error('Excel 파일 구조가 올바르지 않습니다.');
    const start = e.local + 30 + u16(b, e.local + 26) + u16(b, e.local + 28);
    const raw = b.subarray(start, start + e.csize);
    let data;
    if (e.method === 0) data = raw;
    else if (e.method === 8) data = await inflateRaw(raw, Math.min(budget, e.usize || budget));
    else throw new Error('지원하지 않는 Excel 압축 방식입니다.');
    budget -= data.length;
    files[name] = dec.decode(data);
  }
  return { files, names: [...dir.keys()] };
}

/* ───────── XML ───────── */
function xml(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Excel 파일 내용(XML)이 올바르지 않습니다.');
  return doc;
}
const kids = (node, local) => [...node.getElementsByTagNameNS('*', local)];
const textOf = node => {
  // 공유 문자열: <si><t>..</t></si> 또는 서식이 섞인 <si><r><t>..</t></r>...</si>. 발음 표기(rPh)는 제외.
  let s = '';
  for (const t of kids(node, 't')) if (!t.parentNode || t.parentNode.localName !== 'rPh') s += t.textContent;
  return s;
};
function colIndex(ref) {
  const m = /^([A-Z]+)/.exec(ref || '');
  if (!m) return -1;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
/** 숫자 셀 → 문자열. 정수는 지수 표기 없이, 소수는 최대 15자리. */
function numText(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  if (Number.isInteger(n) && Math.abs(n) < 1e21) return BigInt(n).toString();
  return String(Number(n.toPrecision(15)));
}
const resolve = (base, target) => {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const seg of target.split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.') parts.push(seg); }
  return parts.join('/');
};

/**
 * .xlsx → { sheets: [이름], sheet, header: string[], rows: string[][], numeric: Set<"행,열"> }
 * header는 첫 번째 비어 있지 않은 행. rows는 그 아래 비어 있지 않은 행(행 번호는 rowNumbers에).
 */
export async function readXlsx(buffer, { sheet } = {}) {
  const size = buffer.byteLength ?? buffer.length;
  if (size > MAX_FILE_BYTES) throw new Error('파일이 너무 큽니다(최대 5MB).');
  const bytes = new Uint8Array(buffer);
  if (u32(bytes, 0) !== 0x04034b50) {
    throw new Error('Excel(.xlsx) 파일이 아닙니다. 예전 .xls 형식이면 Excel에서 ".xlsx"로 다시 저장해 주세요.');
  }
  const meta = await unzip(bytes, ['xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml']);
  if (!meta.files['xl/workbook.xml']) throw new Error('Excel 통합 문서(workbook)를 찾을 수 없습니다.');
  const wb = xml(meta.files['xl/workbook.xml']);
  const rels = meta.files['xl/_rels/workbook.xml.rels'] ? xml(meta.files['xl/_rels/workbook.xml.rels']) : null;
  const relTarget = {};
  if (rels) for (const r of kids(rels, 'Relationship')) relTarget[r.getAttribute('Id')] = resolve('xl/workbook.xml', r.getAttribute('Target'));
  const sheets = kids(wb, 'sheet').map(s => ({
    name: s.getAttribute('name'),
    path: relTarget[s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || s.getAttribute('r:id')],
    hidden: s.getAttribute('state') === 'hidden' || s.getAttribute('state') === 'veryHidden',
  })).filter(s => s.path);
  if (!sheets.length) throw new Error('시트를 찾을 수 없습니다.');
  const pick = sheet ? sheets.find(s => s.name === sheet) : (sheets.find(s => !s.hidden) || sheets[0]);
  if (!pick) throw new Error('선택한 시트를 찾을 수 없습니다.');
  const strings = meta.files['xl/sharedStrings.xml'] ? kids(xml(meta.files['xl/sharedStrings.xml']), 'si').map(textOf) : [];
  const body = (await unzip(bytes, [pick.path])).files[pick.path];
  if (!body) throw new Error('시트 내용을 찾을 수 없습니다.');
  const ws = xml(body);

  const grid = []; const numeric = new Set(); const rowNumbers = [];
  for (const r of kids(ws, 'row')) {
    const rn = Number(r.getAttribute('r')) || grid.length + 1;
    const vals = []; let any = false; let next = 0;
    for (const c of kids(r, 'c')) {
      let ci = colIndex(c.getAttribute('r'));
      if (ci < 0) ci = next;
      next = ci + 1;
      if (ci >= MAX_COLS) continue;
      const t = c.getAttribute('t') || 'n';
      const v = kids(c, 'v')[0];
      let s = '';
      if (t === 's') s = v ? (strings[Number(v.textContent)] ?? '') : '';
      else if (t === 'inlineStr') { const is = kids(c, 'is')[0]; s = is ? textOf(is) : ''; }
      else if (t === 'str' || t === 'e') s = v ? v.textContent : '';
      else if (t === 'b') s = v ? (v.textContent === '1' ? 'TRUE' : 'FALSE') : '';
      else if (v) { s = numText(v.textContent); numeric.add(`${rowNumbers.length},${ci}`); }
      vals[ci] = s;
      if (s.trim() !== '') any = true;
    }
    for (let i = 0; i < vals.length; i++) if (vals[i] === undefined) vals[i] = '';
    if (!any) continue;
    if (grid.length > MAX_ROWS) throw new Error(`행이 너무 많습니다(최대 ${MAX_ROWS}행).`);
    grid.push(vals); rowNumbers.push(rn);
  }
  if (!grid.length) throw new Error('빈 시트입니다.');
  const width = Math.max(...grid.map(r => r.length));
  const pad = r => { const x = r.slice(); while (x.length < width) x.push(''); return x; };
  // numeric 표시는 머리행을 뺀 행 번호 기준으로 다시 맞춘다
  const shifted = new Set([...numeric].map(k => { const [ri, ci] = k.split(',').map(Number); return `${ri - 1},${ci}`; }).filter(k => !k.startsWith('-')));
  return {
    sheets: sheets.map(s => s.name), sheet: pick.name,
    header: pad(grid[0]).map(h => h.trim()),
    rows: grid.slice(1).map(pad),
    rowNumbers: rowNumbers.slice(1),
    numeric: shifted,
  };
}

/* ───────── 양식 쓰기(.xlsx) ───────── */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function zipStore(files) {
  const chunks = [], central = []; let offset = 0;
  const w16 = v => [v & 0xff, (v >>> 8) & 0xff];
  const w32 = v => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  for (const [name, text] of files) {
    const nb = enc.encode(name), data = enc.encode(text), crc = crc32(data);
    const head = [...w32(0x04034b50), ...w16(20), ...w16(0x0800), ...w16(0), ...w16(0), ...w16(0x21),
      ...w32(crc), ...w32(data.length), ...w32(data.length), ...w16(nb.length), ...w16(0)];
    chunks.push(new Uint8Array(head), nb, data);
    central.push(new Uint8Array([...w32(0x02014b50), ...w16(20), ...w16(20), ...w16(0x0800), ...w16(0), ...w16(0), ...w16(0x21),
      ...w32(crc), ...w32(data.length), ...w32(data.length), ...w16(nb.length), ...w16(0), ...w16(0), ...w16(0), ...w16(0),
      ...w32(0), ...w32(offset)]), nb);
    offset += head.length + nb.length + data.length;
  }
  const csize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array([...w32(0x06054b50), ...w16(0), ...w16(0), ...w16(files.length), ...w16(files.length),
    ...w32(csize), ...w32(offset), ...w16(0)]);
  return new Blob([...chunks, ...central, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  // XML에 쓸 수 없는 제어 문자 제거
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const colName = i => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = (i - m - 1) / 26; } return s; };

/**
 * 머리행 + 행으로 .xlsx Blob을 만든다. 모든 셀은 문자열(inlineStr, 텍스트 서식)이므로 0007 같은 값이 숫자로 바뀌지 않는다.
 * 수식으로 해석될 수 있는 값(= + - @로 시작)은 앞에 '를 붙인다(내보내기 수식 주입 방지).
 * columns: [{ width, list?: string[] }]  list가 있으면 그 열에 선택 목록(데이터 유효성 검사)을 건다.
 */
export function writeXlsx({ sheetName = 'Sheet1', header, rows = [], columns = [], blankRows = 0 }) {
  const safe = v => { const s = v === null || v === undefined ? '' : String(v); return /^[=+\-@\t\r]/.test(s) ? "'" + s : s; };
  const cell = (r, c, v, style) => `<c r="${colName(c)}${r}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${esc(safe(v))}</t></is></c>`;
  const lines = [`<row r="1">${header.map((h, c) => cell(1, c, h, 2)).join('')}</row>`];
  rows.forEach((row, i) => lines.push(`<row r="${i + 2}">${header.map((_, c) => cell(i + 2, c, row[c] ?? '', 1)).join('')}</row>`));
  const last = rows.length + 1 + blankRows;
  const cols = header.map((_, c) => `<col min="${c + 1}" max="${c + 1}" width="${(columns[c] && columns[c].width) || 16}" style="1" customWidth="1"/>`).join('');
  const lists = columns.map((col, c) => col && col.list ? `<dataValidation type="list" allowBlank="1" showErrorMessage="1" errorTitle="선택 목록" error="목록에서 고르세요." sqref="${colName(c)}2:${colName(c)}${Math.max(last, 2)}"><formula1>"${esc(col.list.join(','))}"</formula1></dataValidation>` : '').filter(Boolean);
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${lines.join('')}</sheetData>${lists.length ? `<dataValidations count="${lists.length}">${lists.join('')}</dataValidations>` : ''}</worksheet>`;
  return zipStore([
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${esc(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    // 스타일 0: 기본, 1: 텍스트(@) 서식, 2: 텍스트 + 굵게(머리행)
    ['xl/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="맑은 고딕"/></font><font><b/><sz val="11"/><name val="맑은 고딕"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs></styleSheet>`],
    ['xl/worksheets/sheet1.xml', sheet],
  ]);
}
