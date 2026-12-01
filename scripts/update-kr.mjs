// 한국 종목의 배당수익률을 금융감독원 전자공시(OpenDART)에서 가져와 data.js 로 저장한다.
// 회사가 사업보고서 "배당에 관한 사항"에 직접 신고한 현금배당수익률을 쓴다. 화면 기본값은 가장 최근 사업연도 값(latest)이고, 3년 평균(y)은 참고로 보여 준다.
//
// 실행:  DART_API_KEY 가 환경변수에 있어야 한다.
//   node --env-file=<키가 든 .env 경로> scripts/update-kr.mjs [사업연도]
// 사업연도를 생략하면 작년(올해 - 1)을 쓴다.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const KEY = process.env.DART_API_KEY;
if (!KEY) { console.error('DART_API_KEY 가 없습니다. --env-file 로 키가 든 파일을 지정하세요.'); process.exit(1); }
const YEAR = process.argv[2] || String(new Date().getFullYear() - 1);
const API = 'https://opendart.fss.or.kr/api';

// 우선주는 발행 회사(보통주 코드)의 보고서에서 "우선주" 행을 읽는다.
const PREFERRED = { '005935': '005930' };

// 1) index.html 의 종목 목록에서 한국 종목 코드를 읽는다 (목록을 두 군데서 관리하지 않기 위해)
const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
const stocks = [...html.matchAll(/S\('KR','([^']+)','(\d{5}[0-9A-Z])'/g)].map(m => ({ name: m[1], code: m[2] }));
if (!stocks.length) { console.error('index.html 에서 한국 종목을 찾지 못했습니다.'); process.exit(1); }

// 2) 종목코드(6자리) → DART 고유번호(8자리) 대응표
const zipRes = await fetch(`${API}/corpCode.xml?crtfc_key=${KEY}`);
const zipBuf = Buffer.from(await zipRes.arrayBuffer());
if (zipBuf.subarray(0, 2).toString() !== 'PK') {
  console.error('고유번호 파일을 받지 못했습니다:', zipBuf.toString('utf8').slice(0, 200)); process.exit(1);
}
const zipPath = join(mkdtempSync(join(tmpdir(), 'dart-')), 'corp.zip');
writeFileSync(zipPath, zipBuf);
const xml = execFileSync('unzip', ['-p', zipPath], { maxBuffer: 1 << 28 }).toString('utf8');
const corpOf = {};
for (const b of xml.matchAll(/<list>([\s\S]*?)<\/list>/g)) {
  const corp = b[1].match(/<corp_code>\s*(\d{8})\s*<\/corp_code>/), stock = b[1].match(/<stock_code>\s*(\w{6})\s*<\/stock_code>/);
  if (corp && stock) corpOf[stock[1]] = corp[1];
}

// 3) 종목별 "배당에 관한 사항" 조회
const toNum = v => { const n = parseFloat(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const kr = {}, report = [];
for (const { name, code } of stocks) {
  const issuer = PREFERRED[code] || code;
  const kind = PREFERRED[code] ? '우선' : '보통';
  const corp = corpOf[issuer];
  if (!corp) { report.push([code, name, '고유번호 없음 (ETF·펀드 등)']); continue; }
  const res = await fetch(`${API}/alotMatter.json?crtfc_key=${KEY}&corp_code=${corp}&bsns_year=${YEAR}&reprt_code=11011`);
  const j = await res.json();
  await sleep(150);
  if (j.status !== '000') { report.push([code, name, `자료 없음 (${j.status} ${j.message})`]); continue; }
  const pick = label => {
    const rows = j.list.filter(r => (r.se || '').replace(/\s/g, '').includes(label));
    const row = rows.find(r => (r.stock_knd || '').includes(kind))
      || (kind === '보통' ? rows.find(r => toNum(r.thstrm) !== null) || rows[0] : null);
    return row || null;
  };
  // 당기·전기·전전기 3년 치. "-" 는 그해 배당이 없었다는 뜻이라 0 으로 센다.
  const yRow = pick('현금배당수익률'), dRow = pick('주당현금배당금');
  const years = yRow ? [yRow.thstrm, yRow.frmtrm, yRow.lwfr]
    .filter(v => v !== undefined && v !== null && String(v).trim() !== '')
    .map(v => toNum(v) ?? 0) : [];
  const latest = years.length ? years[0] : null;
  const y = years.length ? Math.round(years.reduce((a, b) => a + b, 0) / years.length * 100) / 100 : null;
  const dps = dRow ? toNum(dRow.thstrm) : null;
  if (y === null) { report.push([code, name, '배당수익률 행을 찾지 못함: ' + [...new Set(j.list.map(r => r.se + '/' + r.stock_knd))].join(', ')]); continue; }
  kr[code] = { y, latest, years, dps, rcept: j.list[0].rcept_no };
  report.push([code, name, '← ' + j.list[0].corp_name, `${years.length}년 평균 ${y}%  (연도별 ${years.join(' / ')}%, 최근 주당 ${dps ?? '?'}원)`]);
}

// 4) 저장
const data = {
  updated: new Date().toISOString().slice(0, 10),
  year: YEAR,
  basis: `${YEAR - 2}~${YEAR} 사업연도 사업보고서`,
  source: '금융감독원 전자공시시스템(DART)',
  kr,
};
writeFileSync(join(ROOT, 'data.js'),
  '// scripts/update-kr.mjs 가 만든 파일입니다. 직접 고치지 마세요.\nwindow.DIV_DATA = ' + JSON.stringify(data, null, 1) + ';\n');
for (const r of report) console.log(r.join('\t'));
console.log(`\n${Object.keys(kr).length} / ${stocks.length} 종목 저장 → data.js`);
