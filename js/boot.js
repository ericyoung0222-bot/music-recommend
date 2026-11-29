// =====================================================================
// 시작 실패 안내 (일반 script — 모듈보다 먼저 실행됨)
// 페이지 JS나 그 JS가 쓰는 파일(예: Firebase CDN www.gstatic.com)을 못 불러오면
// 페이지가 "불러오는 중…"에서 멈춘 채 아무 안내가 없으므로, 그 자리에 이유를 알려 줍니다.
// (학교·회사 네트워크나 광고 차단 프로그램이 Google 서비스를 막는 경우 등)
// =====================================================================
(function () {
  // gapi(구글 로그인 스크립트)가 주소의 jsh= 값으로 불러올 스크립트 경로를 바꾸지 못하게 함
  // (api.js의 비공개 옵션 dpo — 없어져도 로그인은 그대로 동작하고 이 보호만 사라짐. 실제 차단은 CSP의 경로 제한이 함)
  try { (window.___jsl = window.___jsl || {}).dpo = true; } catch (error) { /* 무시 */ }

  // ---- 다른 사이트가 이 페이지를 <iframe>에 넣는 것 막기 (클릭재킹 방어) ----
  // GitHub Pages는 응답 헤더(frame-ancestors, X-Frame-Options)를 설정할 수 없어서 스크립트로 막습니다.
  // 프레임 안이면: 페이지 불러오기를 멈추고(뒤의 모듈·Firebase가 실행되지 않음) 안내만 보여 줍니다.
  // 로컬 개발 주소는 예외 (VS Code 내장 미리보기가 iframe을 씀. 로컬 주소는 공격 대상이 아님)
  var host = window.location.hostname;
  var isLocalDev = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || /\.localhost$/.test(host);
  var framed = true;
  try { framed = window.top !== window.self; } catch (error) { framed = true; }
  if (framed && !isLocalDev) {
    try { Object.defineProperty(window, '__gokFramed', { value: true }); } catch (error) { /* 이미 있음 */ }
    document.documentElement.classList.add('is-framed'); // css/base.css가 본문을 숨김 (멈추기가 안 먹는 브라우저 대비)
    try { window.stop(); } catch (error) { /* 무시 */ }

    var frameNotice = document.createElement('p');
    frameNotice.className = 'boot-notice frame-notice';
    frameNotice.setAttribute('role', 'alert');
    frameNotice.textContent = '이 페이지는 다른 사이트 안에 넣어서 볼 수 없어요. ';
    var topLink = document.createElement('a');
    topLink.href = window.location.origin + window.location.pathname;
    topLink.target = '_top';
    topLink.rel = 'noopener';
    topLink.textContent = '곡찾기를 직접 열기';
    frameNotice.append(topLink);
    var frameBody = document.body || document.documentElement.appendChild(document.createElement('body'));
    frameBody.replaceChildren(frameNotice);
    return;
  }

  // 파일을 더블클릭해서 연 경우(file://)는 브라우저가 JS 모듈을 막으므로 로컬 서버 안내
  var MESSAGE = window.location.protocol === 'file:'
    ? '파일을 더블클릭해서 열면 동작하지 않아요. README의 "로컬에서 실행하기"대로 npx serve . -l 5173 으로 열어 주세요.'
    : '필요한 파일을 불러오지 못했어요. 인터넷 연결이나 광고 차단 설정을 확인하고 새로고침해 주세요. '
      + '(학교·회사 네트워크에서는 Google 서비스가 막혀 있을 수 있어요)';
  var shown = false;

  window.addEventListener('error', function (event) {
    var target = event.target;
    // type="module" 스크립트를 불러오지 못한 경우만 (다른 오류는 각 페이지가 처리)
    if (shown || !(target instanceof HTMLScriptElement) || target.type !== 'module') return;
    shown = true;

    var slot = document.querySelector('[data-js="site-header"]');
    var notice = document.createElement('p');
    notice.className = 'boot-notice';
    notice.setAttribute('role', 'alert');
    notice.textContent = MESSAGE;
    if (slot) slot.replaceChildren(notice);
    else document.body.prepend(notice);
  }, true);
}());
