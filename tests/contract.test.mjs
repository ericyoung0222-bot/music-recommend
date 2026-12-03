// =====================================================================
// 디자인 ↔ 기능 계약 검사 (설치 없음, 정적 검사)
// 실행: node tests/contract.test.mjs
//
// 디자인 PR(CSS, HTML class·문구 수정)이 기능을 깨뜨리지 않았는지 확인합니다.
//  1. JS가 찾는 data-js / data-template 이름이 HTML·partials·templates에 있는지
//  2. 템플릿: 이름이 하나씩만, 맨 바깥 요소가 하나, modal은 <dialog>, suggestion 바깥 요소에 data-js
//  3. 보안(CSP): 인라인 style= / <style> / 인라인 <script> / onclick 같은 속성 금지,
//     모든 페이지에 같은 CSP, 외부 CSS·글꼴 주소는 CSP에 허용된 곳만
//  4. 페이지: <body data-page>, 페이지 스크립트, 헤더·푸터 자리, 건너뛰기 링크(#main)
//  5. 처음에 숨겨 둬야 하는 요소의 hidden, 버튼 type, 별 data-score 1~5, 정렬 option 값
//  6. id 참조(for, aria-controls, aria-labelledby, href="#...")가 같은 페이지에 있는지
//  7. 기능용 CSS: [hidden]{display:none !important}, .visually-hidden, 건너뛰기 링크 :focus,
//     토스트 영역·"추가됨" 표시 영역 pointer-events
//  8. HTML/CSS가 가리키는 로컬 파일(css, js, 이미지, 페이지)이 실제로 있는지
//
// 다른 폴더에서 검사하려면: node tests/contract.test.mjs <프로젝트 폴더>
// =====================================================================

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// 화면 조각 보호 규칙 (브라우저와 같은 규칙을 씀. 이 검사 파일과 같은 폴더 기준 — 검사 대상 폴더의 코드를 실행하지 않음)
import { PARTIALS_POLICY_NAME, PARTIAL_PATHS, findForbiddenPartialHtml } from '../js/utils/partial-guard.js';

const ROOT = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------------
// 설정: 기능이 기대하는 것들 (JS를 바꿀 때 같이 고치세요)
// ---------------------------------------------------------------------

// 처음에 hidden이어야 하는 data-js (JS는 필요할 때 보이게만 함)
const MUST_START_HIDDEN = {
  pages: ['page-content', 'results-section', 'suggestions', 'inapp-notice', 'open-external', 'rename-form'],
  partials: ['user-menu'],
  templates: ['status-link', 'status-retry', 'toast-link', 'card-meta', 'star-clear'],
};

// 템플릿별 맨 바깥 요소 조건
const TEMPLATE_ROOT_RULES = {
  modal: { tag: 'dialog', why: 'modal.js가 dialog.showModal()을 호출함' },
  suggestion: { dataJs: 'suggestion', why: '후보 선택/키보드 이동이 맨 바깥 요소 기준' },
};

// <select data-js="...">에 꼭 있어야 하는 option value
const REQUIRED_OPTION_VALUES = { 'ratings-sort': ['recent', 'score'] };

// ---------------------------------------------------------------------
// 도우미
// ---------------------------------------------------------------------

const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
const read = (file) => fs.readFileSync(file, 'utf8').replace(/^﻿/, '');

function walk(dir, ext) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full, ext);
    return entry.name.endsWith(ext) ? [full] : [];
  });
}

const stripHtmlComments = (html) => html.replace(/<!--[\s\S]*?-->/g, '');
const stripCssComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
// JS 주석 제거 (문자열 속 "https://"는 남김)
const stripJsComments = (js) => js
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:\\'"`])\/\/[^\n]*/g, '$1');

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const TAG_RE = /<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/g;
const ATTR_RE = /([^\s=>/]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

// HTML 태그 목록 [{ tag, attrs, closing, selfClosing, index }]
function parseTags(html) {
  const tags = [];
  for (const m of stripHtmlComments(html).matchAll(TAG_RE)) {
    const attrs = {};
    for (const a of m[3].matchAll(ATTR_RE)) {
      attrs[a[1].toLowerCase()] = a[3] ?? a[4] ?? a[5] ?? '';
    }
    tags.push({ tag: m[2].toLowerCase(), attrs, closing: m[1] === '/', selfClosing: m[4] === '/', index: m.index });
  }
  return tags;
}
const openTags = (html) => parseTags(html).filter((t) => !t.closing);
const classesOf = (t) => (t.attrs.class || '').split(/\s+/).filter(Boolean);

// 맨 바깥 요소 목록 (템플릿 내용용)
function rootElements(html) {
  const roots = [];
  let depth = 0;
  for (const t of parseTags(html)) {
    if (t.closing) { depth -= 1; continue; }
    if (depth === 0) roots.push(t);
    if (!VOID_TAGS.has(t.tag) && !t.selfClosing) depth += 1;
  }
  return roots;
}

// CSS 규칙 목록 [{ selectors: [...], decls: { prop: value } }]
function parseCss(css) {
  const rules = [];
  for (const m of stripCssComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1].trim().split(',').map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean);
    const decls = {};
    for (const d of m[2].split(';')) {
      const i = d.indexOf(':');
      if (i > 0) decls[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim().replace(/\s+/g, ' ');
    }
    rules.push({ selectors, decls });
  }
  return rules;
}
const rulesFor = (rules, selector) => rules.filter((r) => r.selectors.includes(selector));
const declOf = (rules, selector, prop) => rulesFor(rules, selector).map((r) => r.decls[prop]).filter(Boolean).pop();

// ---------------------------------------------------------------------
// 파일 읽기
// ---------------------------------------------------------------------

const pageFiles = fs.readdirSync(ROOT).filter((f) => f.endsWith('.html')).map((f) => path.join(ROOT, f));
const partialFiles = {
  header: path.join(ROOT, 'partials', 'header.html'),
  footer: path.join(ROOT, 'partials', 'footer.html'),
  templates: path.join(ROOT, 'partials', 'templates.html'),
};
const jsFiles = walk(path.join(ROOT, 'js'), '.js').filter((f) => path.basename(f) !== 'config.js');
const cssFiles = walk(path.join(ROOT, 'css'), '.css');

const html = Object.fromEntries([...pageFiles, ...Object.values(partialFiles)].map((f) => [f, read(f)]));
const cssRules = cssFiles.flatMap((f) => parseCss(read(f)));
const headerFooter = html[partialFiles.header] + html[partialFiles.footer];

// 템플릿 { 이름: [내용, ...] }
const templateBodies = {};
for (const m of stripHtmlComments(html[partialFiles.templates]).matchAll(/<template\b([^>]*)>([\s\S]*?)<\/template>/g)) {
  const name = /data-template\s*=\s*"([^"]*)"/.exec(m[1])?.[1];
  if (name !== undefined) (templateBodies[name] ||= []).push(m[2]);
}
const templateOf = (name) => (templateBodies[name] || [''])[0];

const dataJsIn = (src) => openTags(src).map((t) => t.attrs['data-js']).filter(Boolean);

// JS가 쓰는 이름 수집
const JS_USE_RES = [
  { kind: 'one', re: /(?<![\w.$])\$\(\s*(['"`])([^'"`$]+)\1/g },
  { kind: 'many', re: /(?<![\w.$])\$\$\(\s*(['"`])([^'"`$]+)\1/g },
  { kind: 'one', re: /\b(?:setText|setLink)\(\s*[\w.]+\s*,\s*(['"`])([^'"`$]+)\1/g },
  { kind: 'one', re: /\binsertPartial\(\s*(['"`])([^'"`$]+)\1/g },
  { kind: 'one', re: /data-js\s*=\s*\\?(["'])([^"'$\\]+)\\?\1/g },
];
const jsUses = jsFiles.map((file) => {
  const src = stripJsComments(read(file));
  const names = new Map(); // name -> 'one' | 'many'
  for (const { kind, re } of JS_USE_RES) {
    for (const m of src.matchAll(re)) names.set(m[2], names.get(m[2]) === 'many' ? 'many' : kind);
  }
  const templates = [...src.matchAll(/\bcloneTemplate\(\s*(['"`])([^'"`$]+)\1/g)].map((m) => m[2]);
  return { file, names, templates };
});
const manyNames = new Set(jsUses.flatMap((u) => [...u.names].filter(([, k]) => k === 'many').map(([n]) => n)));

// 페이지 이름 ↔ 파일 (js/utils/page.js의 PAGE_FILES)
const pageJs = read(path.join(ROOT, 'js', 'utils', 'page.js'));
const pageFilesBlock = /PAGE_FILES\s*=\s*\{([\s\S]*?)\}/.exec(pageJs)?.[1] ?? '';
const PAGE_FILES = Object.fromEntries([...pageFilesBlock.matchAll(/(\w+)\s*:\s*'([^']+)'/g)].map((m) => [m[1], m[2]]));

// ---------------------------------------------------------------------
// 아주 작은 테스트 실행기
// ---------------------------------------------------------------------

let failed = 0;
let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✔ ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  ✘ ${name}\n${String(error.message).split('\n').map((l) => `      ${l}`).join('\n')}`);
  }
}
// 문제 목록이 비어 있어야 통과
function expectNone(problems, title) {
  assert.ok(problems.length === 0, `${title}\n- ${problems.join('\n- ')}`);
}

// ---------------------------------------------------------------------
// 1. data-js / data-template 이름
// ---------------------------------------------------------------------
console.log('\n== 1. JS가 찾는 이름이 HTML에 있는지 ==');

const allHtmlDataJs = new Set(Object.values(html).flatMap(dataJsIn));

test('기본 검사 대상 파일을 찾음', () => {
  assert.ok(pageFiles.length >= 1, '루트에 *.html이 없어요');
  assert.ok(jsFiles.length >= 1, 'js/ 파일이 없어요');
  assert.ok(Object.keys(PAGE_FILES).length >= 1, 'js/utils/page.js에서 PAGE_FILES를 읽지 못했어요');
  for (const f of Object.values(partialFiles)) assert.ok(fs.existsSync(f), `${rel(f)} 파일이 없어요`);
});

test('JS가 쓰는 data-js 이름이 어딘가의 HTML에 있음', () => {
  const problems = [];
  for (const { file, names } of jsUses) {
    for (const name of names.keys()) {
      if (!allHtmlDataJs.has(name)) problems.push(`${rel(file)}: data-js="${name}"를 찾는데 HTML·partials·templates 어디에도 없어요`);
    }
  }
  expectNone(problems, '없는 data-js');
});

test('페이지 스크립트가 쓰는 이름이 그 페이지(+헤더·푸터·템플릿)에 있음', () => {
  const problems = [];
  for (const { file, names } of jsUses.filter((u) => /[\\/]pages[\\/][\w-]+-page\.js$/.test(u.file))) {
    const page = path.basename(file).replace(/-page\.js$/, '');
    const pageFile = PAGE_FILES[page] && path.join(ROOT, PAGE_FILES[page]);
    if (!pageFile || !html[pageFile]) { problems.push(`${rel(file)}: 짝이 되는 HTML(${page})을 못 찾음`); continue; }
    const scope = new Set(dataJsIn(html[pageFile] + headerFooter + html[partialFiles.templates]));
    for (const name of names.keys()) {
      if (!scope.has(name)) problems.push(`${rel(file)}: data-js="${name}"가 ${rel(pageFile)}에 없어요`);
    }
  }
  expectNone(problems, '페이지에 없는 data-js');
});

test('컴포넌트가 쓰는 이름이 자기 템플릿(또는 헤더·푸터)에 있음', () => {
  const problems = [];
  for (const { file, names, templates } of jsUses.filter((u) => u.templates.length && !/[\\/]pages[\\/]/.test(u.file))) {
    const scope = new Set(dataJsIn(templates.map(templateOf).join('') + headerFooter));
    for (const name of names.keys()) {
      if (!scope.has(name)) problems.push(`${rel(file)}: data-js="${name}"가 템플릿 ${templates.map((t) => `"${t}"`).join(', ')} 안에 없어요`);
    }
  }
  expectNone(problems, '템플릿 밖으로 옮겨진 data-js');
});

test('cloneTemplate로 부르는 템플릿이 정확히 하나씩 있음', () => {
  const problems = [];
  const used = new Set(jsUses.flatMap((u) => u.templates));
  for (const name of used) {
    const count = templateBodies[name]?.length ?? 0;
    if (count !== 1) problems.push(`data-template="${name}"가 ${count}개 (1개여야 함)`);
  }
  for (const [name, bodies] of Object.entries(templateBodies)) {
    if (bodies.length > 1 && !used.has(name)) problems.push(`data-template="${name}"가 ${bodies.length}개`);
  }
  expectNone(problems, '템플릿 개수 문제');
});

test('템플릿마다 맨 바깥 요소가 하나 (+ modal/suggestion 조건)', () => {
  const problems = [];
  for (const [name, bodies] of Object.entries(templateBodies)) {
    const roots = rootElements(bodies[0]);
    if (roots.length !== 1) {
      problems.push(`"${name}": 맨 바깥 요소가 ${roots.length}개 (<${roots.map((r) => r.tag).join('>, <')}>) → 첫 번째만 쓰이고 나머지는 사라져요`);
      continue;
    }
    const rule = TEMPLATE_ROOT_RULES[name];
    if (rule?.tag && roots[0].tag !== rule.tag) problems.push(`"${name}": 맨 바깥 요소가 <${roots[0].tag}> (<${rule.tag}>여야 함: ${rule.why})`);
    if (rule?.dataJs && roots[0].attrs['data-js'] !== rule.dataJs) problems.push(`"${name}": 맨 바깥 요소에 data-js="${rule.dataJs}"가 있어야 해요 (${rule.why})`);
  }
  expectNone(problems, '템플릿 구조 문제');
});

test('한 페이지(또는 템플릿) 안에서 data-js가 겹치지 않음 ($$로 찾는 이름 제외)', () => {
  const problems = [];
  const check = (label, src) => {
    const seen = new Map();
    for (const name of dataJsIn(src)) seen.set(name, (seen.get(name) || 0) + 1);
    for (const [name, count] of seen) {
      if (count > 1 && !manyNames.has(name)) problems.push(`${label}: data-js="${name}"가 ${count}개 (JS는 첫 번째만 씀)`);
    }
  };
  for (const f of pageFiles) check(rel(f), html[f] + headerFooter);
  for (const [name, bodies] of Object.entries(templateBodies)) check(`템플릿 "${name}"`, bodies[0]);
  expectNone(problems, '겹치는 data-js');
});

test('별점: data-js="star" 버튼 5개, data-score 1~5', () => {
  const stars = openTags(templateOf('star-rating')).filter((t) => t.attrs['data-js'] === 'star');
  assert.deepEqual(stars.map((t) => t.attrs['data-score']).sort(), ['1', '2', '3', '4', '5'], 'data-score가 1~5 하나씩이어야 해요');
  assert.ok(stars.every((t) => t.tag === 'button'), '별은 <button>이어야 해요 (키보드·disabled)');
});

test('<select>의 option value가 JS가 기대하는 값', () => {
  const problems = [];
  for (const [name, values] of Object.entries(REQUIRED_OPTION_VALUES)) {
    for (const f of pageFiles) {
      const src = stripHtmlComments(html[f]);
      const m = new RegExp(`<select\\b[^>]*data-js="${name}"[^>]*>([\\s\\S]*?)</select>`).exec(src);
      if (!m) continue;
      const found = openTags(m[1]).filter((t) => t.tag === 'option').map((t) => t.attrs.value);
      for (const v of values) if (!found.includes(v)) problems.push(`${rel(f)}: ${name}에 <option value="${v}">가 없어요`);
    }
  }
  expectNone(problems, 'option value 문제');
});

test('헤더 메뉴의 data-page가 실제 페이지 이름', () => {
  const links = openTags(html[partialFiles.header]).filter((t) => t.attrs['data-js'] === 'nav-link');
  assert.ok(links.length > 0, 'nav-link가 없어요');
  for (const l of links) assert.ok(l.attrs['data-page'] in PAGE_FILES, `nav-link data-page="${l.attrs['data-page']}"는 없는 페이지예요`);
});

// ---------------------------------------------------------------------
// 2. 보안(CSP)과 페이지 구조
// ---------------------------------------------------------------------
console.log('\n== 2. CSP와 페이지 구조 ==');

test('HTML에 인라인 style / <style> / 인라인 <script> / on... 속성 / javascript: 주소가 없음 (CSP)', () => {
  const problems = [];
  for (const [f, src] of Object.entries(html)) {
    const clean = stripHtmlComments(src);
    for (const t of openTags(clean)) {
      if ('style' in t.attrs) problems.push(`${rel(f)}: <${t.tag} style="..."> (CSP가 막음 → class와 CSS로)`);
      for (const a of Object.keys(t.attrs)) if (/^on[a-z]+$/.test(a)) problems.push(`${rel(f)}: <${t.tag} ${a}=...> (CSP가 막음)`);
      for (const a of ['href', 'src', 'action']) if (/^\s*javascript:/i.test(t.attrs[a] || '')) problems.push(`${rel(f)}: ${a}="javascript:..."`);
      if (t.tag === 'style') problems.push(`${rel(f)}: <style> 태그 (CSP가 막음 → css/ 파일로)`);
    }
    for (const m of clean.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      if (/\btype\s*=\s*"importmap"/.test(m[1])) continue; // Firebase 무결성 목록 (아래 "import map" 검사가 해시를 확인)
      if (!/\bsrc\s*=/.test(m[1]) || m[2].trim()) problems.push(`${rel(f)}: 인라인 <script> (CSP가 막음)`);
    }
  }
  expectNone(problems, 'CSP 위반');
});

const cspOf = (src) => {
  const meta = openTags(src).find((t) => t.tag === 'meta' && (t.attrs['http-equiv'] || '').toLowerCase() === 'content-security-policy');
  return meta?.attrs.content ?? null;
};
const parseCsp = (csp) => Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).filter((d) => d[0]).map(([k, ...v]) => [k.toLowerCase(), v]));

test('모든 페이지에 같은 CSP meta가 있고 unsafe-inline이 없음', () => {
  const problems = [];
  const csps = new Set();
  for (const f of pageFiles) {
    const csp = cspOf(html[f]);
    if (!csp) { problems.push(`${rel(f)}: CSP meta가 없어요`); continue; }
    csps.add(csp);
    if (/unsafe-inline|unsafe-eval/.test(csp)) problems.push(`${rel(f)}: CSP에 unsafe-inline/unsafe-eval`);
  }
  if (csps.size > 1) problems.push(`페이지마다 CSP가 달라요 (${csps.size}가지) → 한 곳만 고친 것 같아요`);
  expectNone(problems, 'CSP meta 문제');
});

test('CSP가 "기본 차단 + Trusted Types"를 유지함 (보안 설정을 느슨하게 바꾸지 않았는지)', () => {
  const firstCsp = pageFiles.map((f) => cspOf(html[f])).find(Boolean);
  assert.ok(firstCsp, 'CSP가 없어 검사할 수 없어요');
  const csp = parseCsp(firstCsp);
  const problems = [];
  const is = (k, v) => (csp[k] || []).join(' ') === v;
  if (!is('default-src', "'none'")) problems.push("default-src는 'none'이어야 해요 (필요한 것만 하나씩 허용)");
  if (!is('object-src', "'none'")) problems.push("object-src 'none'이 필요해요");
  if (!is('base-uri', "'none'")) problems.push("base-uri 'none'이 필요해요");
  if (!is('script-src-attr', "'none'")) problems.push("script-src-attr 'none'이 필요해요");
  if (!is('require-trusted-types-for', "'script'")) problems.push("require-trusted-types-for 'script'가 필요해요 (DOM XSS 차단)");
  if (!(csp['trusted-types'] || []).includes(PARTIALS_POLICY_NAME)) problems.push(`trusted-types에 우리 정책 이름(${PARTIALS_POLICY_NAME})이 없어요`);
  for (const bad of ["'allow-duplicates'", 'default', '*']) {
    if ((csp['trusted-types'] || []).includes(bad)) problems.push(`trusted-types에 ${bad}를 넣지 마세요 (아무 코드나 정책을 만들 수 있게 됨)`);
  }
  for (const [k, sources] of Object.entries(csp)) {
    if (k === 'trusted-types') continue;
    for (const s of sources) {
      if (s === '*' || /^(https?:|data:|blob:|wss?:)$/i.test(s)) problems.push(`${k}: ${s} — 전체 허용은 안 돼요`);
      // 예외 하나: 앨범 이미지(Cover Art Archive)는 archive.org의 여러 저장 서버(예: dn710009.ca.archive.org)로
      // 넘겨져서 호스트를 미리 알 수 없음. 이미지(img-src)에만, 이 호스트에만 허용 (이미지는 코드를 실행할 수 없음)
      const allowedWildcard = k === 'img-src' && s === 'https://*.archive.org';
      if (/^https?:\/\/\*/.test(s) && !allowedWildcard) problems.push(`${k}: ${s} — 와일드카드(*) 호스트는 안 돼요 (정확한 호스트만)`);
      if (/^http:/.test(s)) problems.push(`${k}: ${s} — https 주소만 허용해요`);
    }
  }
  // 스크립트는 호스트 전체가 아니라 경로까지 지정 (gstatic·apis.google.com에는 우회에 쓰이는 다른 스크립트가 있음)
  for (const s of csp['script-src'] || []) {
    if (/^https:\/\/[^/]+\/?$/.test(s)) problems.push(`script-src: ${s} — 호스트 전체 대신 경로까지 적어 주세요`);
  }
  // 지시어 전체를 고정: 일부러 바꿀 때는 이 표도 같이 고쳐야 함 (HTML 한 줄만 바꿔서는 통과하지 못함)
  const EXPECTED_CSP = {
    'default-src': "'none'",
    'script-src': /^'self' 'sha256-[A-Za-z0-9+/]{43}=' https:\/\/www\.gstatic\.com\/firebasejs\/\d+\.\d+\.\d+\/ https:\/\/apis\.google\.com\/js\/api\.js https:\/\/apis\.google\.com\/_\/scs\/abc-static\/_\/js\/$/,
    'script-src-attr': "'none'",
    'style-src': "'self'",
    'style-src-attr': "'none'",
    // Last.fm 이미지 주소는 예전에 저장한 플레이리스트·평점의 앨범 이미지 때문에 남겨 둠
    'img-src': "'self' https://lastfm.freetls.fastly.net https://lastfm-img.freetls.fastly.net https://lh3.googleusercontent.com https://is1-ssl.mzstatic.com https://is2-ssl.mzstatic.com https://is3-ssl.mzstatic.com https://is4-ssl.mzstatic.com https://is5-ssl.mzstatic.com https://coverartarchive.org https://archive.org https://*.archive.org",
    'font-src': "'self'",
    'connect-src': "'self' https://itunes.apple.com/search https://labs.api.listenbrainz.org/ https://musicbrainz.org/ws/2/ https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com",
    'frame-src': 'https://my-friend-claude.firebaseapp.com/__/auth/',
    'form-action': "'self'",
    'base-uri': "'none'",
    'object-src': "'none'",
    'require-trusted-types-for': "'script'",
    'trusted-types': `${PARTIALS_POLICY_NAME} firebase-js-sdk-policy gapi#gapi goog#html`,
  };
  for (const [k, want] of Object.entries(EXPECTED_CSP)) {
    const got = (csp[k] || []).join(' ');
    if (want instanceof RegExp ? !want.test(got) : got !== want) {
      problems.push(`${k} 값이 정해 둔 것과 달라요: "${got}" (CSP를 일부러 바꾸는 거라면 tests/contract.test.mjs의 EXPECTED_CSP도 함께 — 개발 담당만)`);
    }
  }
  for (const k of Object.keys(csp)) if (!(k in EXPECTED_CSP)) problems.push(`${k}: 정해 두지 않은 지시어예요`);
  const names = firstCsp.split(';').map((d) => d.trim().split(/\s+/)[0].toLowerCase()).filter(Boolean);
  for (const n of new Set(names)) if (names.filter((x) => x === n).length > 1) problems.push(`${n}: 같은 지시어가 두 번 있어요 (브라우저는 첫 번째만 씀)`);
  // CSP meta는 스크립트·스타일보다 앞에 있어야 그것들에 적용됨
  for (const f of pageFiles) {
    const src = stripHtmlComments(html[f]);
    const metaAt = src.search(/<meta\b[^>]*http-equiv\s*=\s*"Content-Security-Policy"/i);
    const firstLoad = src.search(/<(?:script|link)\b/i);
    if (metaAt === -1 || (firstLoad !== -1 && metaAt > firstLoad)) problems.push(`${rel(f)}: CSP meta는 <script>·<link>보다 앞에 있어야 해요`);
  }
  expectNone(problems, 'CSP가 느슨해졌어요 (개발 담당에게 문의)');
});

test('import map(Firebase 무결성 목록): 모든 페이지에 같은 내용, 모듈보다 먼저, CSP 해시와 일치', () => {
  const problems = [];
  const maps = new Set();
  for (const f of pageFiles) {
    const src = stripHtmlComments(html[f]);
    const found = [...src.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].filter((m) => /\btype\s*=\s*"importmap"/.test(m[1]));
    if (found.length !== 1) { problems.push(`${rel(f)}: <script type="importmap">이 ${found.length}개 (정확히 1개여야 해요)`); continue; }
    const [m] = found;
    maps.add(m[2]);
    const firstModule = src.search(/<script\b[^>]*\btype\s*=\s*"module"/);
    if (firstModule !== -1 && m.index > firstModule) problems.push(`${rel(f)}: import map이 모듈 스크립트보다 뒤에 있어요`);
    const hash = `'sha256-${crypto.createHash('sha256').update(m[2], 'utf8').digest('base64')}'`;
    if (!(parseCsp(cspOf(html[f]) || '')['script-src'] || []).includes(hash)) {
      problems.push(`${rel(f)}: import map 내용이 CSP의 해시와 달라요 → <script type="importmap"> 줄을 고쳤다면 되돌려 주세요 (필요한 해시: ${hash})`);
    }
  }
  if (maps.size > 1) problems.push('페이지마다 import map이 달라요');
  // js/에서 불러오는 외부 모듈은 모두 무결성 목록에 있어야 함
  let integrity = {};
  try { integrity = JSON.parse([...maps][0] || '{}').integrity || {}; } catch { problems.push('import map이 올바른 JSON이 아니에요'); }
  for (const file of jsFiles) {
    for (const m of stripJsComments(read(file)).matchAll(/\b(?:from|import)\s*\(?\s*['"](https?:\/\/[^'"]+)['"]/g)) {
      if (!/^sha(384|512)-[A-Za-z0-9+/]+=*$/.test(integrity[m[1]] || '')) {
        problems.push(`${rel(file)}: ${m[1]} 의 무결성 해시가 import map에 없어요 (Firebase 버전을 바꿨다면 node tests/sri.check.mjs 로 새 해시를 확인)`);
      }
    }
  }
  // 무결성 목록의 주소는 CSP script-src도 허용해야 함 (경로가 /로 끝나면 앞부분 일치, 아니면 정확히 일치 — 브라우저 규칙과 같음)
  const scriptSrc = parseCsp(cspOf(html[pageFiles[0]]) || '')['script-src'] || [];
  const scriptAllowed = (url) => scriptSrc.some((s) => s.startsWith('https://') && (s.endsWith('/') ? url.startsWith(s) : url === s));
  for (const url of Object.keys(integrity)) {
    if (!scriptAllowed(url)) problems.push(`import map: ${url} — CSP script-src가 이 주소를 허용하지 않아요 (Firebase 버전을 바꿨다면 모든 HTML의 script-src 경로 https://www.gstatic.com/firebasejs/<버전>/ 도 함께 바꾸세요)`);
  }
  expectNone(problems, 'import map 문제');
});

test('JS에 위험한 HTML 삽입 코드가 없음 (Trusted Types 통로 한 곳만 사용)', () => {
  // 글자를 HTML/스크립트로 바꾸는 API. 허용: 고정 파일을 TrustedHTML로 받아 넣는 두 곳뿐
  const SINKS = /\b(?:innerHTML|outerHTML)\b|insertAdjacentHTML|document\.write(?:ln)?\b|\bDOMParser\b|createContextualFragment|setHTMLUnsafe|parseHTMLUnsafe|\bsrcdoc\b|\beval\s*\(|\bFunction\s*\(|\bnew\s+Function\b|set(?:Timeout|Interval)\s*\(\s*['"`]/g;
  const ALLOWED = { 'js/layout.js': ['innerHTML'], 'js/components/templates.js': ['DOMParser'] };
  // 허용한 두 곳은 "fetchTrustedHtml로 받은 값만 그대로 넣는" 모양이어야 함
  const TIED = {
    'js/layout.js': [/const\s+html\s*=\s*await\s+fetchTrustedHtml\(\s*path\s*\)/, /template\.innerHTML\s*=\s*html\s*;/],
    'js/components/templates.js': [/const\s+html\s*=\s*await\s+fetchTrustedHtml\(\s*TEMPLATE_PATH\s*\)/, /parseFromString\(\s*html\s*,\s*'text\/html'\s*\)/],
  };
  const problems = [];
  for (const file of jsFiles) {
    if (rel(file) === 'js/utils/partial-guard.js') continue; // 금지 목록 자체 (정규식 안에 금지 낱말이 들어 있음)
    const src = stripJsComments(read(file));
    const hits = [...src.matchAll(SINKS)].map((m) => m[0]);
    const allowed = [...(ALLOWED[rel(file)] || [])];
    for (const hit of hits) {
      const i = allowed.indexOf(hit);
      if (i === -1) problems.push(`${rel(file)}: ${hit.trim()} — 글자를 HTML로 넣는 코드는 쓸 수 없어요 (textContent나 템플릿 복사를 쓰세요)`);
      else allowed.splice(i, 1);
    }
    for (const re of TIED[rel(file)] || []) {
      if (!re.test(src)) problems.push(`${rel(file)}: fetchTrustedHtml(js/utils/trusted-html.js)로 받은 값을 그대로 넣는 코드가 아니에요`);
    }
    if (TIED[rel(file)] && /\bfetch\s*\(|\.text\(\)/.test(src)) problems.push(`${rel(file)}: 이 파일에서는 fetch로 HTML을 직접 받지 마세요 (fetchTrustedHtml만)`);
    if (/\bcreatePolicy\b|\btrustedTypes\b/.test(src) && rel(file) !== 'js/utils/trusted-html.js') {
      problems.push(`${rel(file)}: Trusted Types 정책은 js/utils/trusted-html.js 에서만 만들어요`);
    }
    // trusted-html.js는 주소가 한 글자라도 다르면(?v=, #...) 모듈이 두 번 실행돼 같은 이름의 정책을 또 만들다 오류 → 모든 페이지가 멈춤
    if (/trusted-html\.js(?!['"`])/.test(src)) {
      problems.push(`${rel(file)}: trusted-html.js는 ?v= 같은 꼬리표 없이 불러와야 해요 (두 번 실행되면 Trusted Types 정책 생성이 실패해 모든 페이지가 멈춤)`);
    }
  }
  expectNone(problems, 'DOM XSS 위험 코드');
});

test('화면 조각(partials)에 스크립트·이벤트 속성이 없음 (있으면 사이트가 그 파일을 거부함)', () => {
  const problems = [];
  for (const f of Object.values(partialFiles)) {
    const bad = findForbiddenPartialHtml(html[f]);
    if (bad) problems.push(`${rel(f)}: "${bad}" — <script>, <style>, <link>, <iframe>, on...= 속성, javascript: 주소는 넣을 수 없어요 (주석 안에 적어도 안 돼요. 보이는 글자나 속성 값에 "only=" 처럼 on으로 시작하는 영어 낱말 바로 뒤에 = 를 쓰면 이 검사에 걸려요 → 띄어 쓰거나 다른 표현으로)`);
  }
  const loadable = Object.values(partialFiles).map(rel).sort().join(',');
  if (loadable !== [...PARTIAL_PATHS].sort().join(',')) problems.push(`HTML로 넣는 파일 목록이 js/utils/partial-guard.js와 달라요 (${loadable})`);
  // 보호 규칙 자체가 살아 있는지 (정규식이 무력화되면 위 검사는 항상 통과하므로 따로 확인)
  for (const bad of ['<script>', '< SCRIPT src=x>', '<img src=x onerror=alert(1)>', '<svg/onload=alert(1)>', '<a href="javascript:alert(1)">', '<a href= javascript:alert(1)>', '<iframe srcdoc="x">', '<style>', '<link rel=stylesheet href=x>', '<base href=x>', '<meta http-equiv=refresh>', '<object data=x>', '<embed src=x>']) {
    if (!findForbiddenPartialHtml(bad)) problems.push(`보호 규칙이 ${bad} 를 막지 못해요 (js/utils/partial-guard.js)`);
  }
  for (const good of ['<header class="site-header"><a href="index.html">곡찾기</a><button type="button" data-js="add">담기</button></header>', '<p>HTML · CSS · JavaScript: ES Modules</p>']) {
    if (findForbiddenPartialHtml(good)) problems.push(`보호 규칙이 정상 HTML까지 막아요: ${good.slice(0, 40)}… (js/utils/partial-guard.js)`);
  }
  // 통로(trusted-html.js)가 그 규칙을 실제로 쓰고, 정해진 파일만 받고, 정책을 밖으로 내보내지 않는지
  const tt = stripJsComments(read(path.join(ROOT, 'js', 'utils', 'trusted-html.js')));
  if (!/const bad = findForbiddenPartialHtml\(html\);\s*if \(bad\) throw\b/.test(tt)) problems.push('js/utils/trusted-html.js: createHTML이 보호 규칙으로 검사하고 거부하는 코드가 없어졌어요');
  if (!/if \(!PARTIAL_PATHS\.includes\(path\)\) throw\b/.test(tt)) problems.push('js/utils/trusted-html.js: 정해진 파일(PARTIAL_PATHS)만 받는 검사가 없어졌어요');
  if ([...tt.matchAll(/^export\s/gm)].length !== 1 || !/^export async function fetchTrustedHtml\b/m.test(tt)) problems.push('js/utils/trusted-html.js: export는 fetchTrustedHtml 하나만 있어야 해요 (정책을 밖으로 내보내면 안 됨)');
  if (/window\.[\w$]+\s*=\s*policy\b|globalThis\.[\w$]+\s*=\s*policy\b/.test(tt)) problems.push('js/utils/trusted-html.js: 정책(policy)을 전역에 두면 안 돼요');
  expectNone(problems, '화면 조각 문제');
});

test('다른 사이트의 iframe 안에서는 실행되지 않음 (클릭재킹 방어)', () => {
  // boot.js를 가짜 window/document로 실제 실행해서 동작을 확인 (글자 찾기만으로는 무력화된 코드를 못 잡음)
  const bootSrc = read(path.join(ROOT, 'js', 'boot.js'));
  const runBoot = ({ hostname, framed, crossOriginTop = false }) => {
    const seen = { stopped: false, classes: [], notice: null, flag: false, jsl: null };
    const makeEl = (tag) => ({ tag, className: '', children: [], setAttribute() {}, append(...c) { this.children.push(...c); }, appendChild(c) { this.children.push(c); return c; }, replaceChildren(...c) { this.children = c; seen.notice = c[0] || null; }, prepend() {} });
    const win = { location: { hostname, protocol: 'https:', origin: `https://${hostname}`, pathname: '/music-recommend/index.html', href: `https://${hostname}/music-recommend/index.html` }, stop() { seen.stopped = true; }, addEventListener() {} };
    win.self = win; win.window = win;
    Object.defineProperty(win, 'top', { get() { if (crossOriginTop) throw new Error('SecurityError'); return framed ? {} : win; } });
    const body = makeEl('body');
    win.document = { documentElement: { classList: { add(c) { seen.classes.push(c); } }, appendChild(c) { return c; } }, body, createElement: makeEl, querySelector() { return null; } };
    vm.runInNewContext(bootSrc, { window: win, document: win.document, HTMLScriptElement: function HTMLScriptElement() {}, Object }, { timeout: 2000 });
    seen.flag = win.__gokFramed === true;
    seen.jsl = win.___jsl;
    return seen;
  };
  const framedPublic = runBoot({ hostname: 'ericyoung0222-bot.github.io', framed: true });
  assert.ok(framedPublic.flag && framedPublic.stopped && framedPublic.classes.includes('is-framed') && /frame-notice/.test(framedPublic.notice?.className || ''),
    'js/boot.js: 다른 사이트의 iframe 안에서 멈추지 않아요 (__gokFramed 표시, window.stop(), is-framed, 안내 문구가 모두 있어야 해요)');
  const framedOpaque = runBoot({ hostname: 'example.com', framed: true, crossOriginTop: true });
  assert.ok(framedOpaque.flag && framedOpaque.stopped, 'js/boot.js: window.top을 읽을 수 없을 때(다른 출처)도 프레임으로 보고 멈춰야 해요');
  const topPublic = runBoot({ hostname: 'ericyoung0222-bot.github.io', framed: false });
  assert.ok(!topPublic.flag && !topPublic.stopped && topPublic.classes.length === 0, 'js/boot.js: 평소(프레임이 아닐 때)에는 멈추면 안 돼요');
  for (const host of ['localhost', '127.0.0.1', 'app.localhost']) {
    const local = runBoot({ hostname: host, framed: true });
    assert.ok(!local.flag && !local.stopped, `js/boot.js: 로컬 개발 주소(${host})에서는 프레임 안이어도 동작해야 해요`);
  }
  for (const host of ['localhost.evil.example', 'evil-localhost.example', 'notlocalhost']) {
    assert.ok(runBoot({ hostname: host, framed: true }).flag, `js/boot.js: ${host} 를 로컬 주소로 착각하면 안 돼요`);
  }
  assert.ok(topPublic.jsl?.dpo === true && framedPublic.jsl?.dpo === true, 'js/boot.js: 구글 로그인 로더의 주소 덮어쓰기 차단(window.___jsl.dpo = true)이 없어졌어요');
  assert.ok(/if\s*\(\s*window\.__gokFramed\s*\)\s*throw\b/.test(stripJsComments(read(path.join(ROOT, 'js', 'layout.js')))), 'js/layout.js의 initLayout에서 프레임 검사(if (window.__gokFramed) throw …)가 없어졌어요');
  const hideRules = rulesFor(cssRules, 'html.is-framed body > :not(.frame-notice)');
  assert.ok(hideRules.length >= 1, 'css/base.css의 html.is-framed 규칙이 없어요');
  assert.equal(declOf(cssRules, 'html.is-framed body > :not(.frame-notice)', 'display'), 'none !important',
    'css/base.css의 html.is-framed body > :not(.frame-notice) { display: none !important; } 규칙이 없거나 바뀌었어요');
  const problems = [];
  for (const f of pageFiles) {
    const src = stripHtmlComments(html[f]);
    // async/defer/type을 붙이면 프레임 검사가 모듈보다 늦게 실행될 수 있으므로 정확히 이 모양만 허용
    const boot = src.search(/<script src="js\/boot\.js"><\/script>/);
    const firstModule = src.search(/<script\b[^>]*\btype\s*=\s*"module"/);
    if (boot === -1) problems.push(`${rel(f)}: <script src="js/boot.js"></script> 줄이 없거나 바뀌었어요 (async, defer, ?v= 등을 붙이지 마세요)`);
    else if (firstModule !== -1 && boot > firstModule) problems.push(`${rel(f)}: js/boot.js가 모듈 스크립트보다 먼저 와야 해요`);
  }
  expectNone(problems, 'boot.js 순서');
});

// CSP 소스 목록이 주소를 허용하는지 (간단 버전: 'self', https://host, https://*.host)
function cspAllows(sources = [], url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  return sources.some((s) => {
    if (s === '*' || s === `${u.protocol}`) return true;
    const m = /^(https?:)\/\/(\*\.)?([^/:]+)/.exec(s);
    if (!m || m[1] !== u.protocol) return false;
    return m[2] ? u.hostname.endsWith(`.${m[3]}`) : u.hostname === m[3];
  });
}

test('외부 CSS·글꼴·이미지 주소가 CSP에 허용된 곳 (예: 웹폰트 CDN 추가 시)', () => {
  const firstCsp = pageFiles.map((f) => cspOf(html[f])).find(Boolean);
  assert.ok(firstCsp, 'CSP가 없어 검사할 수 없어요');
  const csp = parseCsp(firstCsp);
  const pick = (k) => csp[k] || csp['default-src'] || [];
  const problems = [];
  for (const [f, src] of Object.entries(html)) {
    for (const t of openTags(src)) {
      if (t.tag === 'link' && /^https?:/i.test(t.attrs.href || '') && /stylesheet|preload/.test(t.attrs.rel || '')
        && !cspAllows(pick('style-src'), t.attrs.href)) problems.push(`${rel(f)}: <link href="${t.attrs.href}"> → CSP style-src에 없음 (개발 담당에게 요청)`);
    }
  }
  for (const f of cssFiles) {
    const css = stripCssComments(read(f));
    for (const m of css.matchAll(/@import\s+(?:url\()?\s*['"]?(https?:[^'")\s]+)/gi)) {
      if (!cspAllows(pick('style-src'), m[1])) problems.push(`${rel(f)}: @import ${m[1]} → CSP style-src에 없음`);
    }
    for (const block of css.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
      for (const m of block[1].matchAll(/url\(\s*['"]?(https?:[^'")\s]+)/gi)) {
        if (!cspAllows(pick('font-src'), m[1])) problems.push(`${rel(f)}: 글꼴 ${m[1]} → CSP font-src에 없음`);
      }
    }
    for (const m of css.replace(/@font-face\s*\{[^}]*\}/gi, '').replace(/@import[^;]*;/gi, '').matchAll(/url\(\s*['"]?(https?:[^'")\s]+)/gi)) {
      if (!cspAllows(pick('img-src'), m[1])) problems.push(`${rel(f)}: 이미지 ${m[1]} → CSP img-src에 없음`);
    }
  }
  expectNone(problems, 'CSP가 막는 외부 주소');
});

test('페이지마다 data-page, 페이지 스크립트, 헤더·푸터 자리가 있음', () => {
  const problems = [];
  for (const f of pageFiles) {
    const tags = openTags(html[f]);
    const body = tags.find((t) => t.tag === 'body');
    const page = body?.attrs['data-page'];
    if (!page) { problems.push(`${rel(f)}: <body data-page="...">가 없어요`); continue; }
    if (PAGE_FILES[page] !== path.basename(f)) problems.push(`${rel(f)}: data-page="${page}"인데 PAGE_FILES에는 ${PAGE_FILES[page] ?? '없음'}`);
    const want = `js/pages/${page}-page.js`;
    // ?v=... (캐시 무효화 번호)는 허용
    const script = tags.find((t) => t.tag === 'script' && (t.attrs.src || '').split('?')[0] === want);
    if (!script) problems.push(`${rel(f)}: <script type="module" src="${want}">가 없어요`);
    else if (script.attrs.type !== 'module') problems.push(`${rel(f)}: ${want}는 type="module"이어야 해요`);
    for (const slot of ['site-header', 'site-footer']) {
      if (!tags.some((t) => t.attrs['data-js'] === slot)) problems.push(`${rel(f)}: data-js="${slot}" 자리가 없어요 (헤더/푸터·토스트가 안 나옴)`);
    }
  }
  expectNone(problems, '페이지 구조 문제');
});

test('건너뛰기 링크(#main)와 <main id="main">', () => {
  const problems = [];
  for (const f of pageFiles) {
    const tags = openTags(html[f]);
    const skip = tags.find((t) => t.tag === 'a' && t.attrs.href === '#main');
    if (!skip) { problems.push(`${rel(f)}: <a href="#main"> 건너뛰기 링크가 없어요`); continue; }
    if (!tags.some((t) => t.attrs.id === 'main')) problems.push(`${rel(f)}: id="main"이 없어요`);
    const cls = classesOf(skip);
    const ok = cls.some((c) => rulesFor(cssRules, `.${c}`).length
      && cssRules.some((r) => r.selectors.some((s) => new RegExp(`^\\.${c}:focus(-visible|-within)?$`).test(s))));
    if (!ok) problems.push(`${rel(f)}: 건너뛰기 링크 class(${cls.join(' ') || '없음'})에 CSS 규칙과 :focus 규칙이 없어요`);
  }
  expectNone(problems, '건너뛰기 링크 문제');
});

test('처음에 숨겨 둬야 하는 요소에 hidden 속성이 있음', () => {
  const problems = [];
  const checkIn = (label, src, names) => {
    for (const t of openTags(src)) {
      if (names.includes(t.attrs['data-js']) && !('hidden' in t.attrs)) problems.push(`${label}: data-js="${t.attrs['data-js']}"에 hidden이 빠졌어요`);
    }
  };
  for (const f of pageFiles) checkIn(rel(f), html[f], MUST_START_HIDDEN.pages);
  checkIn('partials/header.html', html[partialFiles.header], MUST_START_HIDDEN.partials);
  checkIn('partials/templates.html', html[partialFiles.templates], MUST_START_HIDDEN.templates);
  expectNone(problems, 'hidden 누락');
});

test('모든 <button>에 type이 있음 (form 안에서 실수로 제출되지 않게)', () => {
  const problems = [];
  for (const [f, src] of Object.entries(html)) {
    for (const t of openTags(src)) {
      if (t.tag === 'button' && !t.attrs.type) problems.push(`${rel(f)}: <button${t.attrs['data-js'] ? ` data-js="${t.attrs['data-js']}"` : ''}>에 type이 없어요 (type="button")`);
    }
  }
  expectNone(problems, 'type 없는 버튼');
});

test('id 참조(for, aria-*, href="#...")가 같은 페이지에 있음', () => {
  const problems = [];
  for (const f of pageFiles) {
    const tags = openTags(html[f] + headerFooter);
    const ids = new Set(tags.map((t) => t.attrs.id).filter(Boolean));
    for (const t of tags) {
      const refs = [
        ['for', t.attrs.for],
        ['aria-controls', t.attrs['aria-controls']],
        ['aria-labelledby', t.attrs['aria-labelledby']],
        ['aria-describedby', t.attrs['aria-describedby']],
        ['href', /^#[^#]+$/.test(t.attrs.href || '') ? t.attrs.href.slice(1) : ''],
      ];
      for (const [attr, value] of refs) {
        for (const id of (value || '').split(/\s+/).filter(Boolean)) {
          if (!ids.has(id)) problems.push(`${rel(f)}: <${t.tag} ${attr}="${attr === 'href' ? '#' : ''}${id}">가 가리키는 id가 없어요`);
        }
      }
    }
  }
  expectNone(problems, '끊어진 id 참조');
});

test('HTML·CSS가 가리키는 로컬 파일이 있음', () => {
  const problems = [];
  const exists = (base, ref) => fs.existsSync(path.join(base, decodeURIComponent(ref.split(/[?#]/)[0])));
  const isLocal = (ref) => ref && !/^([a-z]+:|\/\/|#|data:)/i.test(ref);
  for (const [f, src] of Object.entries(html)) {
    for (const t of openTags(src)) {
      const refs = [];
      if (t.tag === 'link') refs.push(t.attrs.href);
      if (t.tag === 'script' || t.tag === 'img') refs.push(t.attrs.src);
      if (t.tag === 'a' && /\.html([?#]|$)/.test(t.attrs.href || '')) refs.push(t.attrs.href);
      // partials/templates는 페이지(루트) 기준 경로
      for (const ref of refs.filter(isLocal)) if (!exists(ROOT, ref)) problems.push(`${rel(f)}: "${ref}" 파일이 없어요`);
    }
  }
  for (const f of cssFiles) {
    for (const m of stripCssComments(read(f)).matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
      if (isLocal(m[1]) && !exists(path.dirname(f), m[1])) problems.push(`${rel(f)}: url(${m[1]}) 파일이 없어요`);
    }
  }
  expectNone(problems, '없는 파일');
});

// ---------------------------------------------------------------------
// 3. 기능에 필요한 CSS
// ---------------------------------------------------------------------
console.log('\n== 3. 기능용 CSS ==');

test('[hidden] { display: none !important }', () => {
  const value = declOf(cssRules, '[hidden]', 'display');
  assert.ok(value && /^none\s*!important$/.test(value), `[hidden] 규칙이 없거나 바뀌었어요 (지금: ${value ?? '없음'}) → 숨긴 요소가 보이게 돼요`);
});

test('.visually-hidden이 화면에서 숨김 (스크린리더 전용 글자)', () => {
  assert.ok(rulesFor(cssRules, '.visually-hidden').length, '.visually-hidden 규칙이 없어요');
  assert.equal(declOf(cssRules, '.visually-hidden', 'position'), 'absolute', 'position: absolute가 필요해요');
  assert.equal(declOf(cssRules, '.visually-hidden', 'overflow'), 'hidden', 'overflow: hidden이 필요해요');
  const clip = declOf(cssRules, '.visually-hidden', 'clip') || declOf(cssRules, '.visually-hidden', 'clip-path');
  const tiny = declOf(cssRules, '.visually-hidden', 'width') === '1px';
  assert.ok(clip || tiny, 'clip(또는 clip-path)이나 width: 1px가 필요해요');
  // 쓰는 곳이 있으면 HTML에서 class를 지우지 않았는지도 확인
  const used = Object.values(html).some((src) => openTags(src).some((t) => classesOf(t).includes('visually-hidden')));
  assert.ok(used, 'HTML에서 visually-hidden class를 쓰는 곳이 하나도 없어요 (숨김 제목이 화면에 보일 수 있음)');
});

test('토스트 영역이 클릭을 막지 않고, 토스트 자체는 눌림', () => {
  const region = openTags(html[partialFiles.footer]).find((t) => t.attrs['data-js'] === 'toast-region');
  assert.ok(region, 'footer에 toast-region이 없어요');
  const toastRoot = rootElements(templateOf('toast'))[0];
  assert.ok(toastRoot, 'toast 템플릿이 없어요');
  const regionNone = classesOf(region).some((c) => declOf(cssRules, `.${c}`, 'pointer-events') === 'none');
  if (regionNone) {
    const toastAuto = classesOf(toastRoot).some((c) => declOf(cssRules, `.${c}`, 'pointer-events') === 'auto');
    assert.ok(toastAuto, '토스트 영역이 pointer-events: none인데 토스트에 pointer-events: auto가 없어요 → 닫기·로그인 링크가 안 눌려요');
  }
});

test('"추가됨" 표시 영역이 화면을 덮어도 클릭을 막지 않음', () => {
  const region = openTags(html[partialFiles.footer]).find((t) => t.attrs['data-js'] === 'hud-region');
  assert.ok(region, 'footer에 data-js="hud-region"이 없어요 ("플레이리스트에 추가됨" 표시 자리)');
  assert.ok(classesOf(region).includes('hud-region'), 'hud-region 요소의 class="hud-region"을 지우거나 바꾸지 마세요 (JS도 이 이름으로 만들어요)');
  const covers = ['fixed', 'absolute'].includes(declOf(cssRules, '.hud-region', 'position'));
  if (covers) {
    assert.equal(declOf(cssRules, '.hud-region', 'pointer-events'), 'none',
      '.hud-region이 화면 위에 떠 있는데 pointer-events: none이 없어요 → 표시가 뜬 동안 화면 전체가 안 눌려요');
  }
});

// ---------------------------------------------------------------------
console.log(failed ? `\n실패 ${failed}개 / 통과 ${passed}개` : `\n모든 계약 검사 통과 (${passed}개)`);
process.exitCode = failed ? 1 : 0;
