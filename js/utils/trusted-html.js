// =====================================================================
// Trusted Types: 글자를 HTML로 바꿔 넣는 "유일한 통로"
//
// CSP의 require-trusted-types-for 'script' 때문에 이 사이트에서는 innerHTML, DOMParser 같은 곳에
// 일반 글자를 넣으면 브라우저가 막습니다 (DOM XSS 차단). 헤더·푸터·템플릿 파일만은 HTML로
// 넣어야 하므로, 아래 정책 하나만 그 일을 할 수 있게 했습니다.
//  - 정책은 export하지 않음 → 고정된 세 파일을 같은 출처에서 받아 올 때만 TrustedHTML이 만들어짐
//  - 받아 온 내용에 스크립트·이벤트 속성이 있으면 거부 (파일이 바뀐 것을 알아채는 장치)
//
// ⚠️ 이 파일은 ?v= 를 붙여 불러오지 마세요. 두 번 실행되면 같은 이름의 정책을 또 만들다 오류가 납니다.
// =====================================================================

import { PARTIALS_POLICY_NAME, PARTIAL_PATHS, findForbiddenPartialHtml } from './partial-guard.js';

function createHTML(html) {
  const bad = findForbiddenPartialHtml(html);
  if (bad) throw new TypeError(`화면 조각에 허용되지 않은 내용이 있어요: ${bad}`);
  return html;
}

// Trusted Types를 모르는 옛 브라우저에서는 같은 검사만 하고 글자를 그대로 씀
const policy = window.trustedTypes?.createPolicy
  ? window.trustedTypes.createPolicy(PARTIALS_POLICY_NAME, { createHTML })
  : { createHTML };

// 고정 파일을 받아 TrustedHTML(옛 브라우저에서는 검사한 글자)로 돌려줌
export async function fetchTrustedHtml(path) {
  if (!PARTIAL_PATHS.includes(path)) throw new TypeError(`HTML로 넣을 수 없는 경로예요: ${path}`);
  // 같은 출처 안의 리다이렉트(.html을 떼는 호스팅 등)는 따라가고, 다른 출처로 넘어가면 브라우저가 요청을 실패시킴
  const response = await fetch(path, { mode: 'same-origin' });
  if (!response.ok) throw new Error(`${path}을(를) 불러오지 못했어요 (${response.status})`);
  const finalUrl = new URL(response.url);
  if (finalUrl.origin !== window.location.origin) throw new TypeError(`다른 출처의 HTML은 넣을 수 없어요: ${path}`);
  // 요청한 그 파일이 맞는지 (.html 유무만 달라도 됨)
  const wanted = new URL(path, window.location.href).pathname.replace(/\.html$/, '');
  if (finalUrl.pathname.replace(/\.html$/, '') !== wanted) throw new TypeError(`예상하지 못한 주소로 넘어갔어요: ${path}`);
  return policy.createHTML(await response.text());
}
