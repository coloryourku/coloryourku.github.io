// ColorYourKU 관리자 CSV 유틸 (브라우저 전용, 서버로는 필요한 열만 보낸다).
// - RFC 4180 파서(BOM, 따옴표, CRLF), 크기 제한
// - 내보내기 수식 주입 방지(= + - @ 탭 CR로 시작하면 ' 접두)
// - 전화번호 뒷자리: 문자열 유지, 앞자리 0 누락을 추측하지 않음

export const MAX_BYTES = 2 * 1024 * 1024;

export function parseCSV(text) {
  if (typeof text !== 'string') throw new Error('CSV 텍스트가 아닙니다.');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = [];
  let row = [], cell = '', i = 0, quoted = false;
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      cell += c; i++; continue;
    }
    if (c === '"' && cell === '') { quoted = true; i++; continue; }
    if (c === ',') { row.push(cell); cell = ''; i++; continue; }
    if (c === '\r' || c === '\n') {
      row.push(cell); rows.push(row); row = []; cell = '';
      if (c === '\r' && text[i + 1] === '\n') i++;
      i++; continue;
    }
    cell += c; i++;
  }
  if (quoted) throw new Error('따옴표가 닫히지 않은 셀이 있습니다.');
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  const nonEmpty = rows.filter(r => r.some(v => v.trim() !== ''));
  if (!nonEmpty.length) throw new Error('빈 파일입니다.');
  const header = nonEmpty[0].map(h => h.trim());
  return { header, rows: nonEmpty.slice(1) };
}

const FORMULA = /^[=+\-@\t\r]/;
export function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (FORMULA.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) || s !== s.trim() ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export function toCSV(header, rows) {
  return '\ufeff' + [header, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** 전화번호 뒷자리. full=true면 숫자만 남겨 끝 4자리(원본 번호는 서버로 보내지 않음). */
export function phoneLast4(raw, full) {
  const s = String(raw ?? '').trim();
  if (full) {
    const d = s.replace(/[^0-9]/g, '');
    if (d.length < 8) return { error: '전체 전화번호가 아닙니다' };
    return { value: d.slice(-4) };
  }
  if (/^[0-9]{4}$/.test(s)) return { value: s };
  if (/^[0-9]{1,3}$/.test(s)) return { error: '4자리가 아닙니다(엑셀이 앞자리 0을 지웠을 수 있음, 추측하지 않음)' };
  return { error: '숫자 4자리가 아닙니다' };
}

const STATUS = {
  pending: 'pending', '접수': 'pending', '대기': 'pending',
  confirmed: 'confirmed', '참가 확정': 'confirmed', '참가확정': 'confirmed', '확정': 'confirmed',
  cancelled: 'cancelled', canceled: 'cancelled', '취소': 'cancelled',
};
export function normStatus(raw) {
  const s = String(raw ?? '').trim();
  return STATUS[s] ?? STATUS[s.toLowerCase()] ?? null;
}

export const PARTICIPANT_HEADER = ['application_ref', 'name', 'phone_last4', 'division', 'application_status'];
/** 소속 학부(고정 4개). 코드는 DB saeteo_divisions와 같다. 학부·학과를 따로 받지 않고 이 하나로 통합한다. */
export const DIVISIONS = Object.freeze([
  { code: 'BME', name: '바이오의공학부' }, { code: 'HPM', name: '보건정책관리학부' },
  { code: 'BSM', name: '바이오시스템의과학부' }, { code: 'HES', name: '보건환경융합과학부' }]);
/** 소속 학부 글자(이름 또는 코드, 공백 무시) → 코드. 4개 중 하나가 아니면 null. DB saeteo_division_of와 같은 규칙. */
export function divisionCode(v) {
  const s = String(v ?? '').normalize('NFC').replace(/\s/g, '');
  if (!s) return null;
  const d = DIVISIONS.find(x => x.code === s.toUpperCase() || x.name === s);
  return d ? d.code : null;
}
export const divisionName = code => (DIVISIONS.find(d => d.code === code) || {}).name || '';
/**
 * 소속 학부 하나로 통합. division(소속 학부·학부·소속 열)과 department(학과 열, 이전 파일 호환)를 함께 본다.
 * 둘 다 값이 있는데 가리키는 학부가 다르면(또는 학과 값이 4개 학부가 아니면) 덮어쓰지 않고 오류.
 * 반환: { code, name, error }
 */
export function unifyDivision(divisionText, departmentText) {
  const dv = String(divisionText ?? '').trim().normalize('NFC'), dp = String(departmentText ?? '').trim().normalize('NFC');
  if (dv && dp && divisionCode(dv) !== divisionCode(dp)) {
    return { code: null, name: '', error: `학부(${dv})와 학과(${dp}) 값이 다릅니다 — 소속 학부 하나로 맞춰 주세요` };
  }
  const v = dv || dp;
  if (!v) return { code: null, name: '', error: '소속 학부 없음' };
  const code = divisionCode(v);
  if (!code) return { code: null, name: '', error: `소속 학부는 ${DIVISIONS.map(d => d.name).join('·')} 중 하나여야 합니다(입력: ${v})` };
  return { code, name: divisionName(code), error: null };
}
/** Excel 신청 명단 양식 머리글(한글). guessMapping이 그대로 인식한다. */
export const PARTICIPANT_XLSX_HEADER = ['신청 ID(비우면 자동)', '소속 학부', '이름', '전화번호 뒷자리', '신청 상태', '이메일', '개인정보 활용 동의'];
export const GROUP_HEADER = ['application_ref', 'group_code', 'group_name'];
const ALIASES = {
  application_ref: ['application_ref', '신청id', '신청 id', '신청번호', '응답id', 'id', '신청 id(비우면 자동)'],
  name: ['name', '이름', '성명', '이름(실명)'],
  phone_last4: ['phone_last4', '전화번호 뒷자리', '뒷자리', '전화번호뒷자리', '전화번호 뒷자리 4자리', '휴대폰 뒷자리'],
  phone_full: ['phone', '전화번호', '연락처', '휴대폰', '휴대전화'],
  // 소속 학부 하나로 통합: 소속 학부·학부·소속 열은 division, 학과 열은 department(이전 파일 호환, 값이 다르면 오류)
  department: ['department', '학과', '전공', '학과명'],
  division: ['division', 'division_code', '소속 학부', '소속학부', '학부', '학부명', '소속', '학부/학과'],
  application_status: ['application_status', '신청 상태', '상태', 'status'],
  email: ['email', 'e-mail', '이메일', '이메일 주소', '메일', '이메일 주소(인증용)'],
  consent: ['consent', '개인정보 활용 동의', '개인정보 수집 및 이용 동의', '개인정보 동의', '동의 여부'],
  group_code: ['group_code', '조 코드', '조코드'],
  group_name: ['group_name', '조명', '조 이름', '조'],
};
/** 헤더 자동 매핑(사용자가 화면에서 바꿀 수 있음). 반환: {field: columnIndex} */
export function guessMapping(header, fields) {
  const low = header.map(h => h.trim().toLowerCase());
  const m = {};
  // 별칭 순서가 우선순위('학과'가 있으면 학과 열을 department로, '학부' 열은 division으로)
  for (const f of fields) {
    m[f] = -1;
    for (const a of ALIASES[f] || [f]) { const i = low.indexOf(a); if (i >= 0) { m[f] = i; break; } }
  }
  // 구글 폼 질문 제목처럼 긴 머리글: 정확히 맞는 열이 없을 때만 포함 여부로 찾는다(한 열을 두 항목에 쓰지 않음).
  const used = new Set(Object.values(m).filter(i => i >= 0));
  const contains = { name: ['이름', '성명'], phone_full: ['전화번호', '연락처', '휴대폰', '휴대전화', '핸드폰'], division: ['소속 학부', '학부', '소속'], department: ['학과'],
    email: ['이메일', '메일'], consent: ['개인정보', '동의'] };
  for (const f of fields) {
    if (m[f] >= 0 || !contains[f]) continue;
    const i = low.findIndex((h, j) => !used.has(j) && contains[f].some(w => h.includes(w)) && !(f === 'phone_full' && h.includes('뒷자리')));
    if (i >= 0) { m[f] = i; used.add(i); }
  }
  return m;
}

/** 새 신청 ID(파일에 신청 ID가 없을 때만). 한 번 읽은 파일 안에서 고정되고, 저장 후에는 그 사람의 ID가 된다. */
/** 개인정보 활용 동의 응답: 명시적 거부(비동의·동의하지 않음·아니오)만 비공개, 그 외(동의·빈 칸)는 공개. 서버와 같은 규칙. */
export function consentAnswer(v) {
  const s = String(v ?? '').replace(/\s+/g, '');
  return !/(비동의|미동의|동의하지않|동의안|거부|아니오|아니요|^no$|^n$|false)/i.test(s);
}

export function newRef(prefix = 'XL') {
  const b = crypto.getRandomValues(new Uint8Array(8));
  return `${prefix}-` + [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}

/**
 * 신청 명단 행 정규화. mapping: {application_ref,name,phone_last4|phone_full,division,department?,application_status} → index
 * opts(선택): { defaultStatus: 상태 열이 없을 때 쓸 상태, genRefs: 신청 ID가 빈 행의 ID 배열(미리 만든 값) }
 * - 소속 학부 하나로 통합: 학부(소속 학부) 열과 학과 열 중 값이 있는 것을 쓰고, 둘 다 있고 다르면 오류(덮어쓰지 않음).
 *   서버로는 division과 department 모두 같은 학부 이름을 보낸다(기존 DB 구조 그대로).
 * - Excel 숫자 셀(parsed.numeric)인 뒷자리 4자리 열은 앞자리 0이 이미 지워졌을 수 있어 4자리가 아니면 오류(추측 안 함).
 */
export function participantRows(parsed, mapping, useFullPhone, opts = {}) {
  const out = [], issues = [];
  parsed.rows.forEach((r, i) => {
    const get = f => (mapping[f] >= 0 ? (r[mapping[f]] ?? '') : '');
    const errs = [];
    let ref = get('application_ref').trim();
    if (!ref && opts.genRefs) ref = opts.genRefs[i];
    if (!ref) errs.push('신청 ID 없음(자동 생성·병합하지 않음)');
    const name = get('name').trim().normalize('NFC');
    if (!name) errs.push('이름 없음');
    const phoneCol = useFullPhone ? mapping.phone_full : mapping.phone_last4;
    const ph = phoneLast4(useFullPhone ? get('phone_full') : get('phone_last4'), useFullPhone);
    if (ph.error) errs.push('전화번호: ' + ph.error + (parsed.numeric && parsed.numeric.has(`${i},${phoneCol}`) && !useFullPhone
      ? ' — Excel 숫자 칸입니다. 열 서식을 "텍스트"로 바꾸고 0007처럼 다시 입력해 주세요.' : ''));
    const dv = unifyDivision(get('division'), get('department'));
    if (dv.error) errs.push(dv.error);
    const st = mapping.application_status >= 0 ? normStatus(get('application_status')) : (opts.defaultStatus || null);
    if (!st) errs.push('신청 상태 없음/오류(pending·confirmed·cancelled 또는 접수·참가 확정·취소로 명시)');
    const row = { application_ref: ref, name, phone_last4: ph.value ?? '', division: dv.name, department: dv.name, application_status: st ?? '' };
    // 개인정보 활용 동의 열이 있으면: 명시적 거부가 아닌 행은 모두 "조원에게 이름 공개 + 이메일 인증 사용".
    // 동의 열이 없으면 동의 정보·이메일을 보내지 않는다(기존 값 유지).
    if (mapping.consent >= 0) {
      row.name_public = consentAnswer(get('consent'));
      if (row.name_public && mapping.email >= 0) {
        const em = get('email').trim();
        if (em && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) errs.push('이메일 형식 오류');
        if (em) row.email = em;
      }
    }
    out.push(row);
    issues.push(errs);
  });
  return { rows: out, issues };
}

export const GROUP_TEMPLATE_HEADER = ['application_ref', 'name', 'division', 'group_code', 'group_name'];
export function groupRows(parsed, mapping) {
  return parsed.rows.map(r => {
    const row = {
      application_ref: (r[mapping.application_ref] ?? '').trim(),
      group_code: (r[mapping.group_code] ?? '').trim(),
      group_name: (r[mapping.group_name] ?? '').trim(),
    };
    // 학부 열이 있으면 함께 보내 서버가 신청 명단의 학부와 같은지 확인한다(다른 학부 오배정 방지).
    if (mapping.division >= 0) row.division = (r[mapping.division] ?? '').trim().normalize('NFC');
    return row;
  });
}

export function download(filename, text) {
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'), url = URL.createObjectURL(blob);
  a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
