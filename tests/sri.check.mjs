// =====================================================================
// Firebase CDN 파일 무결성(SRI) 확인 — 네트워크가 필요합니다.
// 실행: node tests/sri.check.mjs
//
// 모든 HTML의 <script type="importmap"> 안 "integrity" 목록에 적힌 해시가
// 실제 CDN 파일과 같은지 받아서 비교합니다. (브라우저도 같은 비교를 하고, 다르면 실행을 거부합니다)
//
// Firebase 버전을 올릴 때:
//  1) js/firebase.js의 주소(버전)를 바꾸고
//  2) 이 파일을 실행하면 "새 해시"가 출력됩니다
//  3) 모든 HTML의 import map, CSP의 'sha256-…'(import map 자체의 해시),
//     CSP script-src의 https://www.gstatic.com/firebasejs/<버전>/ 경로를 함께 바꿉니다
//     → node tests/contract.test.mjs 가 필요한 CSP 해시를 알려 줍니다
// =====================================================================

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const mapText = /<script\b[^>]*type="importmap"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
if (!mapText) {
  console.error('✘ index.html에서 <script type="importmap">을 찾지 못했어요');
  process.exit(1);
}
const integrity = JSON.parse(mapText).integrity || {};
const entries = Object.entries(integrity);
if (entries.length === 0) {
  console.error('✘ import map에 integrity 목록이 비어 있어요');
  process.exit(1);
}

let failed = 0;
for (const [url, expected] of entries) {
  const [algo] = expected.split('-');
  try {
    const response = await fetch(url, { redirect: 'error' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const actual = `${algo}-${crypto.createHash(algo).update(bytes).digest('base64')}`;
    const cors = response.headers.get('access-control-allow-origin');
    if (actual !== expected) {
      failed += 1;
      console.log(`  ✘ ${url}\n      적어 둔 해시: ${expected}\n      새 해시:      ${actual}\n      (우리가 버전을 바꾼 게 아니라면 CDN 파일이 바뀐 것 — 원인을 확인하기 전에는 해시를 고치지 마세요)`);
    } else if (cors !== '*') {
      failed += 1;
      console.log(`  ✘ ${url}\n      Access-Control-Allow-Origin이 * 가 아니에요 (${cors}) → 브라우저가 무결성 검사를 못 해요`);
    } else {
      console.log(`  ✔ ${url} (${bytes.length} bytes)`);
    }
  } catch (error) {
    failed += 1;
    console.log(`  ✘ ${url}\n      받지 못했어요: ${error.message}`);
  }
}

// 구글 로그인 로더(gapi) 경로 확인: CSP script-src에 적어 둔 apis.google.com 경로가 api.js 안에 그대로 있는지
// (구글이 이 내부 경로를 바꾸면 로그인 창이 뜨지 않으므로, 여기서 먼저 알아채려는 것)
const cspText = /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/.exec(html)?.[1] ?? '';
const gapiPrefixes = (cspText.split(';').map((d) => d.trim().split(/\s+/)).find((d) => d[0] === 'script-src') ?? [])
  .filter((s) => s.startsWith('https://apis.google.com/') && s.endsWith('/'));
if (gapiPrefixes.length === 0) {
  failed += 1;
  console.log('  ✘ CSP script-src에서 apis.google.com 경로(…/_/js/)를 찾지 못했어요');
}
for (const prefix of gapiPrefixes) {
  const pathPart = new URL(prefix).pathname; // 예: /_/scs/abc-static/_/js/
  try {
    const response = await fetch('https://apis.google.com/js/api.js', { redirect: 'error' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if ((await response.text()).includes(pathPart)) {
      console.log(`  ✔ 구글 로그인 로더 경로 그대로 (${pathPart})`);
    } else {
      failed += 1;
      console.log(`  ✘ 구글 로그인 로더(api.js)에 ${pathPart} 경로가 없어요\n      구글이 경로를 바꾼 것 같아요 → 로그인 창이 안 뜰 수 있어요. 모든 HTML의 CSP script-src 경로를 새 경로로 바꾸세요`);
    }
  } catch (error) {
    failed += 1;
    console.log(`  ✘ https://apis.google.com/js/api.js 를 받지 못했어요: ${error.message}`);
  }
}

console.log(failed ? `\n실패 ${failed}개` : `\nFirebase 파일 ${entries.length}개 해시 일치, 구글 로그인 로더 경로 확인`);
process.exitCode = failed ? 1 : 0;
