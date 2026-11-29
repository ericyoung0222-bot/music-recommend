// =====================================================================
// 화면 조각(partials) 보호 규칙 — 브라우저(trusted-html.js)와 PR 자동 검사(tests/contract.test.mjs)가 같이 씀
// 이 파일은 window/document를 쓰지 않습니다 (Node에서도 그대로 불러올 수 있게).
// =====================================================================

// CSP의 trusted-types 목록에 등록한 우리 정책 이름 (바꾸면 모든 HTML의 CSP도 같이 바꿔야 함)
export const PARTIALS_POLICY_NAME = 'gokchatgi-partials';

// HTML로 끼워 넣어도 되는 파일은 이 셋뿐
export const PARTIAL_PATHS = Object.freeze(['partials/header.html', 'partials/footer.html', 'partials/templates.html']);

// 화면 조각에 절대 없어야 하는 것 (살균기가 아니라 "파일이 바뀌었는지" 알아채는 장치)
//  - 실행되는 태그: <script> <iframe> <object> <embed> <base> <link> <meta> <style>
//  - 이벤트 속성: onclick= 같은 on...=
//  - 속성 값으로 쓰인 javascript: 주소 (보이는 글자 "JavaScript: …"는 괜찮음), srcdoc=
// eslint-disable-next-line no-control-regex
export const FORBIDDEN_PARTIAL_HTML = /<\s*(?:script|iframe|object|embed|base|link|meta|style)\b|[\s/"']on[a-z]+\s*=|=\s*["']?[\x00-\x20]*javascript\s*:|srcdoc\s*=/i;

// 문제가 있으면 이유(문자열), 없으면 null
export function findForbiddenPartialHtml(html) {
  const match = FORBIDDEN_PARTIAL_HTML.exec(String(html));
  return match ? match[0].trim() : null;
}
