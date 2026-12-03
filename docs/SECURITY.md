# 보안 정리 (SECURITY)

곡찾기는 서버 없이 GitHub Pages에 올린 **정적 사이트**입니다. 브라우저가 음악 정보 API(iTunes·ListenBrainz·MusicBrainz, 모두 키 없음)와 Firebase에 직접 요청하므로, "브라우저에 있는 코드는 누구나 보고 고칠 수 있다"는 전제에서 보안을 설계했습니다. 데이터 보호는 **Firestore 보안 규칙**(서버에서 실행됨)이 맡고, 화면 쪽은 **XSS 방어·CSP·주소 검사**로 피해를 줄입니다.

> 용어
> - **보안 규칙(Firestore Security Rules)**: Firebase 서버가 모든 읽기/쓰기 요청마다 검사하는 조건. 브라우저 코드를 고쳐도 피할 수 없음
> - **XSS**: 남이 넣은 글자가 HTML/스크립트로 실행되는 공격
> - **CSP(Content-Security-Policy)**: "이 페이지는 이 출처의 스크립트·이미지만 쓴다"고 브라우저에 알려 주는 목록
> - **리퍼러 제한**: API 키를 정해진 사이트 주소에서만 쓸 수 있게 하는 Google Cloud 설정

---

## 1. 적용한 보안 조치

### 1-1. Firestore 보안 규칙 (`firestore.rules`)

| 경로 | 읽기 | 쓰기 조건 |
|---|---|---|
| `users/{uid}` | 본인만 | **만들기만** 가능 (수정·삭제 금지). 필드는 `displayName`, `photoURL`, `createdAt` 정확히 3개, 문자열 200자 이하, `createdAt`은 서버 시각 |
| `users/{uid}/playlists/{id}` | 본인만 | 필드는 `name`, `createdAt`, `updatedAt`, `tracks` 정확히 4개. `name` 문자열 1~50자, `tracks` 리스트 200개 이하, 새로 담는 곡(마지막 원소)은 정해진 6개 필드·문자열 200자 이하. `updatedAt`은 서버 시각, `createdAt`은 만들 때 서버 시각·수정할 때 바꿀 수 없음. 삭제는 본인 |
| `users/{uid}/ratings/{trackKey}` | 본인만 | 필드는 `score`, `title`, `artist`, `image`, `url`, `updatedAt` 정확히 6개. `score`는 1~5 정수, 문자열 200자 이하, `updatedAt`은 서버 시각. 삭제는 본인 |
| `tracks/{trackKey}/ratings/{uid}` | **누구나** (평균 표시용) | 문서 ID가 내 uid일 때만. 필드는 `score`, `updatedAt` 정확히 2개, `score` 1~5 정수, `updatedAt` 서버 시각. 삭제는 본인 |
| 그 밖의 모든 경로 | 거부 | 거부 |

"서버 시각"은 클라이언트가 `serverTimestamp()`로 보낸 값만 통과한다는 뜻입니다(`== request.time`). 그래서 날짜를 마음대로 조작할 수 없습니다.

### 1-2. 클라이언트 코드 ↔ 보안 규칙 대조표

규칙은 "정확히 이 필드만" 허용하므로, 코드가 보내는 필드와 한 글자라도 다르면 저장이 막힙니다. 아래처럼 하나씩 맞췄습니다. (코드에서 저장 필드를 바꾸면 이 표와 `firestore.rules`를 함께 고쳐야 합니다.)

| 작업 (파일·함수) | 경로 | 보내는 필드 | 통과하는 규칙 조건 |
|---|---|---|---|
| 최초 로그인 (`js/auth.js` `ensureUserDoc`) | `users/{uid}` (setDoc, 처음 한 번) | `displayName`·`photoURL`(200자로 자름), `createdAt: serverTimestamp()` | create: 본인, 필드 3개, 200자, 서버 시각 |
| 플레이리스트 만들기 (`js/playlist.js` `createPlaylist`) | `users/{uid}/playlists/{자동ID}` (addDoc) | `name`(1~50자로 검사), `createdAt`·`updatedAt: serverTimestamp()`, `tracks: []` | create: 필드 4개, 이름 길이, 빈 리스트, 서버 시각 |
| 새 플레이리스트 만들며 곡 담기 (`createPlaylistWithTrack`) | 위와 같음 | 위와 같음 + `tracks: [곡 1개]` (곡 = `key`, `title`, `artist`, `image`, `url`(각 200자로 자름), `addedAt: Timestamp.now()`) | 위 + 마지막 곡 형식 검사 |
| 이름 바꾸기 (`renamePlaylist`) | 같은 문서 (updateDoc) | `name`, `updatedAt: serverTimestamp()` | update: 합쳐진 문서 기준 필드 4개, `createdAt` 그대로 |
| 곡 담기 (`addTrackToPlaylist`, 트랜잭션) | 같은 문서 (get → update) | `tracks: [...기존, 새 곡]`(200개 넘으면 앱이 먼저 막음), `updatedAt` | read 본인 + update 조건, 마지막(새) 곡 형식 |
| 곡 빼기 (`removeTrackFromPlaylist`, 트랜잭션) | 같은 문서 | `tracks: 필터한 배열`, `updatedAt` | 위와 같음 |
| 플레이리스트 삭제 (`deletePlaylist`) | 같은 문서 (deleteDoc) | — | delete: 본인 |
| 평점 저장·수정 (`js/rating.js` `saveRating`, writeBatch) | `users/{uid}/ratings/{key}` + `tracks/{key}/ratings/{uid}` | ① `score`, `title`·`artist`·`image`·`url`(200자), `updatedAt` ② `score`, `updatedAt` | 두 문서 각각 필드 고정·점수 1~5 정수·서버 시각. 하나라도 실패하면 batch 전체가 취소됨 |
| 평점 삭제 (`deleteRating`, writeBatch) | 위 두 문서 | — | 둘 다 delete: 본인 |
| 목록·필터·평균 (`listPlaylists`, `listMyRatings`, `getLowRatedKeys`, `getTrackStats`) | 읽기 | — | 내 문서는 본인, 곡별 평점 집계는 공개 읽기 |

### 1-3. XSS 방어

- 곡 제목·가수·플레이리스트 이름 등 **사용자 입력과 API 응답은 모두 `textContent`로** 화면에 넣습니다(`js/utils/dom.js` `setText`). HTML로 해석되지 않으므로 `<script>`가 들어 있어도 글자로만 보입니다.
- 글자를 HTML로 바꾸는 곳은 **두 곳뿐**입니다: 헤더·푸터를 넣는 `innerHTML`(`js/layout.js`)과 템플릿 파일을 읽는 `DOMParser`(`js/components/templates.js`). 둘 다 `js/utils/trusted-html.js`의 **Trusted Types 정책**(`gokchatgi-partials`)이 같은 출처의 고정 파일 3개(`partials/header.html`·`footer.html`·`templates.html`)를 받아 검사한 결과만 넣을 수 있습니다. (검사 규칙 `js/utils/partial-guard.js`는 살균기가 아니라 파일이 바뀐 것을 알아채는 장치입니다.)
- **Trusted Types 강제**: CSP의 `require-trusted-types-for 'script'` 때문에, 그 밖의 코드가 `innerHTML`·`document.write`·`DOMParser`·`script.src` 등에 일반 글자를 넣으면 브라우저가 오류를 내고 막습니다. 즉 누군가 실수로 위험한 코드를 추가해도 DOM XSS가 되지 않습니다. (Chrome/Edge 83+, Safari 26+, Firefox 148+. 그보다 옛 브라우저에서는 위의 검사와 PR 자동 검사의 "위험 코드 금지"만 적용됩니다.)
- 링크 주소는 `http:`/`https:`만 허용합니다(`js/utils/dom.js` `safeUrl`). `javascript:` 같은 주소는 링크를 숨깁니다. 곡 카드의 곡 정보 링크(Apple Music·MusicBrainz, 예전에 저장한 곡은 Last.fm)와 "YouTube" 링크는 그 사이트의 https 주소일 때만 보입니다(`safeHostUrl`, 허용 호스트는 `js/components/track-card.js`의 `SOURCE_SITES`) — API 응답이나 저장된 값이 조작돼도 다른 사이트로 보내지 않습니다.
- 저장소(sessionStorage)에서 읽은 값과 캐시된 API 응답은 모양을 확인하고 필요한 글자만 다시 담아 씁니다.
- 컴포넌트 HTML은 `partials/templates.html`의 `<template>`을 복사해 쓰므로, JS 안에서 HTML 문자열을 이어 붙이지 않습니다.

### 1-4. 로그인 후 이동 주소 검사 (열린 리다이렉트 방지)

`login.html?next=...`의 `next`는 **우리 사이트의 정해진 페이지 이름**(`index`, `recommend`, `playlists`, `playlist`, `ratings` + `.html` + 안전한 문자만 쓴 쿼리)일 때만 이동합니다(`js/utils/page.js` `isSafeNextPath`). `next=https://나쁜사이트`처럼 바깥 주소를 넣어도 홈으로 갑니다.

### 1-5. Content-Security-Policy (모든 HTML의 meta 태그)

| 지시어 | 허용한 출처 | 이유 |
|---|---|---|
| `default-src` | `'none'` | **기본은 전부 차단**하고, 필요한 것만 아래에서 하나씩 허용 |
| `script-src` | `'self'`, `'sha256-…'`, `https://www.gstatic.com/firebasejs/13.4.0/`, `https://apis.google.com/js/api.js`, `https://apis.google.com/_/scs/abc-static/_/js/` | 우리 JS, import map(아래 1-10)의 해시, Firebase SDK, 구글 로그인 스크립트. **호스트 전체가 아니라 경로까지** 지정 — `www.gstatic.com`·`apis.google.com`에는 CSP 우회에 쓰이는 다른 스크립트(AngularJS, 콜백 주소)가 있기 때문 |
| `script-src-attr`, `style-src-attr` | `'none'` | `onclick=`, `style=` 같은 인라인 속성 차단 |
| `connect-src` | `'self'`, `https://itunes.apple.com/search`, `https://labs.api.listenbrainz.org/`, `https://musicbrainz.org/ws/2/`, `https://identitytoolkit.googleapis.com`, `https://securetoken.googleapis.com`, `https://firestore.googleapis.com` | 음악 정보 API(경로까지 지정), Firebase 로그인·토큰 갱신·Firestore. `*.googleapis.com` 와일드카드를 쓰지 않음 — 다른 사람의 Google 저장소로 데이터를 빼돌리는 길을 막으려고. (세 호스트는 Firebase SDK 13.4.0 소스에서 확인) |
| `img-src` | `'self'`, `https://lastfm.freetls.fastly.net`, `https://lastfm-img.freetls.fastly.net`, `https://lh3.googleusercontent.com`, `https://is1-ssl.mzstatic.com` ~ `https://is5-ssl.mzstatic.com`, `https://coverartarchive.org`, `https://archive.org`, `https://*.archive.org` | iTunes 앨범 이미지, Cover Art Archive 앨범 이미지, 예전에 저장한 곡의 Last.fm 이미지, 구글 프로필 사진. **와일드카드 예외 하나**: Cover Art Archive는 이미지를 archive.org의 저장 서버(예: `dn710009.ca.archive.org`)로 넘겨 보내는데 서버 이름을 미리 알 수 없어서 `*.archive.org`를 이미지에만 허용 (이미지는 코드를 실행할 수 없음, 계약 검사가 이 한 항목만 예외로 둠) |
| `frame-src` | `https://my-friend-claude.firebaseapp.com/__/auth/` | Firebase 로그인 보조 iframe (그 경로만) |
| `style-src`, `font-src` | `'self'` | 인라인 스타일·외부 글꼴 없음 |
| `object-src`, `base-uri` | `'none'` | 플러그인 차단, `<base>` 바꿔치기 차단 |
| `form-action` | `'self'` | 바깥으로 폼 전송 차단 |
| `require-trusted-types-for` | `'script'` | 1-3의 Trusted Types 강제 |
| `trusted-types` | `gokchatgi-partials`, `firebase-js-sdk-policy`, `gapi#gapi`, `goog#html` | 정책을 만들 수 있는 이름 목록: 우리 것 하나, Firebase SDK 것 하나, 구글 로그인 스크립트 것 둘. 그 밖의 이름으로는 정책을 만들 수 없음 |

- GitHub Pages는 응답 헤더를 바꿀 수 없어서 `<meta http-equiv>`로 넣었습니다. meta에서는 무시되는 `frame-ancestors`, `report-uri`, `sandbox`는 넣지 않았습니다. (`frame-ancestors` 대신 1-9의 방법을 씀)
- 인라인 `<script>`(import map 하나는 해시로 허용)나 `onclick=` 같은 인라인 이벤트가 없어서 `'unsafe-inline'`·`'unsafe-eval'` 없이 동작합니다.
- **CSP는 PR 자동 검사가 지시어 하나하나를 고정**합니다(`tests/contract.test.mjs`의 `EXPECTED_CSP`). HTML에서 호스트를 하나 더하거나 지시어를 빼면 검사가 실패합니다.
- 구글 로그인 스크립트 경로(`/_/scs/abc-static/_/js/`)는 구글이 정한 내부 경로입니다. 구글이 바꾸면 로그인 창이 뜨지 않으므로, `tests/sri.check.mjs`가 매주 이 경로가 그대로인지 확인합니다.

### 1-6. 외부 링크

새 창으로 여는 외부 링크(Apple Music·MusicBrainz·Last.fm 곡 정보, YouTube 검색, 소스 코드, 푸터의 데이터 출처, Firebase)는 모두 `rel="noopener noreferrer"`를 붙여, 열린 페이지가 우리 페이지를 조작하거나 주소를 넘겨받지 못하게 했습니다.

### 1-7. API 키 제한 (Google Cloud 콘솔)

Firebase 웹 API 키(`Browser key (auto created by Firebase)`)에 **HTTP 리퍼러 제한**을 걸었습니다.

- 허용: `https://music.wonnyoi.com/*`(배포), `http://localhost:5173/*`(로컬 테스트), `https://my-friend-claude.firebaseapp.com/*`(로그인 처리 페이지), `https://ericyoung0222-bot.github.io/*`(예전 주소 — 전환이 자리 잡으면 제거)
- 효과: 키를 복사해도 다른 사이트에서는 우리 Firebase 프로젝트를 호출할 수 없습니다.
- 그래서 로컬 테스트는 `npx serve . -l 5173`처럼 **5173 포트**로 해야 합니다.
- 확인(2026-11-29): 허용한 주소(`music.wonnyoi.com`, `localhost:5173`)에서는 로그인 준비 호출이 200, 허용하지 않은 주소(`localhost:5174`)에서는 403으로 거부됨. (이 제한은 2026-11-29에 다시 설정했습니다. 그 전에는 콘솔에 제한이 "없음"으로 되어 있었습니다.)
- Google 로그인 앱(OAuth 동의 화면)은 **프로덕션 단계 · 외부**라서 Google 계정이 있는 누구나 로그인할 수 있습니다.

### 1-8. 그 밖의 설정

- Firebase Authentication **승인된 도메인**: `music.wonnyoi.com`(배포), `localhost`(개발). 예전 주소 `ericyoung0222-bot.github.io`는 새 주소로 넘어가는 것이 확인되면 지웁니다.
- 배포 주소는 전용 도메인 `music.wonnyoi.com`입니다. GitHub 계정에서 `wonnyoi.com`의 소유를 인증해 두어(Pages → Verified domains) 다른 사람이 이 도메인을 자기 GitHub Pages에 붙일 수 없습니다. 루트 `wonnyoi.com`과 다른 서브도메인은 서로 다른 출처라서, 거기에 다른 사이트를 올려도 이 앱의 로그인 정보에 접근할 수 없습니다.
- 로그인 방법은 구글 로그인 하나만 사용
- `js/config.js`의 Firebase 설정값은 공개되어도 되는 값이며, 데이터 보호는 보안 규칙이 담당합니다.

### 1-12. Cloudflare (사이트 앞단)

`music.wonnyoi.com`으로 오는 요청은 먼저 Cloudflare를 거친 뒤 GitHub Pages로 갑니다(프록시). 덕분에 GitHub Pages만으로는 못 하던 것을 합니다.

| 설정 | 값 | 효과 |
|---|---|---|
| 암호화 모드 | Full (strict) | 방문자↔Cloudflare, Cloudflare↔GitHub 모두 HTTPS이고, GitHub 쪽 인증서도 검증 |
| Always Use HTTPS | 켬 | `http://` 요청은 모두 `https://`로 넘김 |
| 최소 TLS 버전 | 1.2 (TLS 1.3 켬) | 오래된 TLS 1.0·1.1 접속 거부 |
| HSTS | 켬. max-age 6개월(15552000초), 서브도메인 포함, preload 끔 | 한 번 방문한 브라우저는 `wonnyoi.com`과 모든 서브도메인을 HTTPS로만 접속. 첫 요청을 가로채 HTTP로 낮추는 공격 차단 |
| 응답 헤더 규칙 "Security headers" | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`(카메라·마이크·위치 등 끔), `Cross-Origin-Opener-Policy: same-origin-allow-popups`, `Cross-Origin-Resource-Policy: same-origin` | 브라우저가 헤더만 보고 프레임 삽입을 거부(1-9의 스크립트 방어는 예비로 남김), 파일 형식 추측 금지, 다른 사이트가 우리 파일을 끌어다 쓰지 못함 |
| 요청 속도 제한 "Rate limit per IP" | 한 IP가 10초에 200회를 넘기면 10초 차단 | 스캐너·무차별 요청 완화 |
| 방문자 분석 스크립트(RUM) 자동 삽입 | 끔 | Cloudflare가 페이지에 스크립트를 끼워 넣지 않음 (우리 CSP도 막고 있었음) |

- `Referrer-Policy`를 `no-referrer`나 `same-origin`으로 바꾸면 안 됩니다. Firebase 호출에 주소(Referer)가 실리지 않아 1-7의 API 키 제한에 걸려 로그인이 막힙니다.
- `Cross-Origin-Opener-Policy`를 `same-origin`으로 바꾸면 안 됩니다. Google 로그인 팝업과 통신할 수 없게 됩니다.
- **Bot Fight Mode는 켜지 않았습니다.** 페이지에 인라인 스크립트를 끼워 넣어 CSP와 충돌하고, GitHub가 인증서를 갱신할 때 보내는 확인 요청까지 막을 수 있기 때문입니다.
- 포트 스캔: 방문자가 닿는 곳은 Cloudflare의 서버라서 웹 포트만 열려 있고, 원본(GitHub)의 주소는 DNS에 드러나지 않습니다.
- DNS에는 GitHub 도메인 인증용 TXT 레코드(`_github-pages-challenge-…`)가 있습니다. 지우면 인증이 풀리니 그대로 둡니다.

### 1-9. 다른 사이트의 iframe에 넣지 못하게 (클릭재킹 방어)

다른 사이트가 우리 페이지를 투명한 `<iframe>`으로 깔아 놓고 클릭을 유도하는 공격(클릭재킹)을 막습니다. 보통은 `frame-ancestors` 응답 헤더로 막지만 GitHub Pages에서는 헤더를 설정할 수 없어서 스크립트로 막았습니다.

- 모든 페이지가 맨 먼저 실행하는 `js/boot.js`가 "프레임 안인지"를 확인하고, 프레임 안이면 **페이지 불러오기를 멈춥니다**(`window.stop()`). 뒤에 오는 앱 코드와 Firebase가 실행되지 않고 안내 문구만 보입니다.
- 멈추기가 안 먹는 브라우저를 대비해 `css/base.css`가 본문을 숨기고, `initLayout()`이 한 번 더 확인합니다.
- 이 앱은 모든 동작이 JS로 이루어지므로, 공격자가 `sandbox`로 스크립트를 꺼 버리면 눌러도 아무 일도 일어나지 않습니다.
- 로컬 개발 주소(`localhost`, `127.0.0.1`)는 예외입니다. (VS Code 내장 미리보기가 iframe을 씀)

### 1-10. Firebase 파일 무결성 (SRI)

Firebase SDK는 Google CDN에서 받아 옵니다. CDN의 파일이 바뀌거나 중간에서 바꿔치기되면 우리 사이트에서 남의 코드가 실행되므로, **파일의 해시(sha384)를 미리 적어 두고 다르면 브라우저가 실행을 거부**하게 했습니다.

- 모든 HTML의 `<script type="importmap">` 안 `integrity` 목록에 Firebase 파일 3개의 해시가 있습니다. (ES 모듈에는 `<script integrity>`를 붙일 수 없어서 import map을 씀. Chrome/Edge 127+, Safari 18+, Firefox 138+)
- 확인: `node tests/sri.check.mjs` — 실제 CDN 파일을 받아 해시를 비교합니다. 자동 검사가 main에 올라올 때와 매주 한 번 실행합니다.
- Firebase 버전을 올릴 때는 해시와 CSP도 함께 바꿔야 합니다. 순서는 `tests/sri.check.mjs` 맨 위에 있습니다.

### 1-11. 저장소와 자동 검사의 보안

- `main`은 보호 브랜치: PR + 자동 검사 통과 + **코드 소유자(신원영) 승인**이 있어야 합쳐집니다(`.github/CODEOWNERS`). 승인 뒤에 새 커밋이 올라오면 승인이 취소됩니다.
- 자동 검사(`tests/contract.test.mjs`)의 보안 항목: CSP 고정, import map 해시, 위험한 HTML 삽입 코드 금지, 화면 조각에 스크립트·이벤트 속성 금지, 프레임 방어 동작(`boot.js`를 실제로 실행해 확인).
- GitHub Actions: 액션을 태그 대신 **커밋 SHA로 고정**, 토큰은 읽기 전용, 체크아웃 뒤 토큰을 남기지 않음. 새 버전은 Dependabot이 PR로 알려 줍니다.
- GitHub 기능: 비밀 값 스캔과 push 차단, CodeQL 코드 스캔, 취약점 비공개 제보를 켰습니다.

---

## 2. 테스트 결과

### 2-1. 보안 규칙 자동 테스트 (Firestore 에뮬레이터, 2026-11-23)

`tests/firestore-rules.test.mjs` — 실제 DB가 아닌 에뮬레이터에서, 클라이언트 코드와 **같은 필드**로 읽기/쓰기를 시도합니다. **49개 모두 기대대로 동작**했습니다. (실행 방법은 파일 맨 위 주석)

**허용되어야 하는 것 (17개, 모두 허용됨)**
사용자 문서 만들기·읽기, 플레이리스트 만들기(빈 것/곡 1개와 함께), 이름 바꾸기, 곡 담기·빼기(트랜잭션), 목록 정렬 조회, 200곡 저장, 삭제, 평점 저장·수정(batch), 내 평점 목록, 2점 이하 필터, 곡 평균·인원 집계(다른 사용자·비로그인), 평점 삭제(batch)

**막혀야 하는 것 (32개, 모두 거부됨)**

| 시도 | 결과 |
|---|---|
| 다른 사람의 사용자 문서·플레이리스트·평점 읽기 | 거부 |
| 다른 사람의 플레이리스트에 쓰기 | 거부 |
| 로그인 없이 곡별 평점 쓰기 / 남의 uid로 곡별 평점 쓰기 | 거부 |
| 점수 6, 0, 3.5, 문자열 "5" | 거부 |
| 평점에 허용 안 된 필드 추가 / 필드 빠뜨리기 / 제목 201자 | 거부 |
| `updatedAt`을 클라이언트 시각으로 보내기 | 거부 |
| 플레이리스트 이름 빈 문자열 / 51자, 곡 201개, `tracks`가 리스트가 아님, 추가 필드 | 거부 |
| `createdAt` 위조 / 수정 때 `createdAt` 바꾸기 / `updatedAt` 클라이언트 시각 | 거부 |
| 새로 담는 곡에 허용 안 된 필드 / 제목 201자 / 곡 대신 문자열 | 거부 |
| 사용자 문서 수정 / 삭제(지우고 다시 만들기 우회) / 추가 필드 / 이름 201자 | 거부 |
| 규칙에 없는 경로(`admin/config`, `users/{uid}/secrets/x`) 쓰기 | 거부 |

### 2-2. 독립 검토

규칙과 코드를 서로 다른 관점(기능 호환성, 공격자, 규칙 문법)의 검토자 3명이 따로 읽고, 나온 지적은 다시 반박 검증을 거쳤습니다. 확인된 지적 중 "사용자 문서 삭제 후 재생성으로 수정 금지 우회"는 규칙에서 삭제를 막아 고쳤고, 나머지는 아래 "남은 한계"에 적었습니다.

### 2-3. 배포 사이트 수동 확인 (2026-11-23, 모두 통과)

| 항목 | 결과 |
|---|---|
| 새 규칙 배포 후: 구글 로그인, 플레이리스트 만들며 담기·기존 플레이리스트에 담기·빼기·이름 변경·삭제, 별점 주기·수정·삭제, 평균 표시, 내 평점 정렬 | 통과 |
| CSP 적용 후: 콘솔에 CSP 위반·`permission-denied` 없음 | 통과 |
| API 키 리퍼러 제한 후: 로그아웃 → 재로그인, 별점·플레이리스트 저장 | 통과 |
| 로그아웃 상태로 `playlists.html` 직접 접속 → 로그인 페이지로 이동 | 통과 |

---

## 3. 남은 한계와 이유

| 한계 | 왜 남았나 | 줄이는 방법 |
|---|---|---|
| **예전 Last.fm API 키가 git 기록에 남음** | 2026년 12월까지 브라우저가 Last.fm을 직접 불러서 키가 코드에 있었음 | 지금은 키가 필요 없는 API로 옮겨 코드에서 지움. 키 자체는 Last.fm API 계정 페이지에서 폐기해야 함(Pro 구독이 없어 이미 아무 응답도 받을 수 없음) |
| **무료 음악 API의 요청 한도** | iTunes는 접속 주소마다 1분에 20번쯤, MusicBrainz는 1초에 1번. 넘으면 한동안 거부됨 | 보충 요청은 1분에 14번에서 멈추고, MusicBrainz는 1.1초 간격으로 한 줄로 보냄. 같은 요청은 탭 안에 캐시. 한도에 걸리면 "1분쯤 뒤에 다시" 안내 |
| **곡별 평점은 계정 ID(uid)와 점수가 공개 읽기** | 평균과 인원수를 누구나 볼 수 있으려면 `tracks/{곡}/ratings`를 공개해야 함. 문서 ID가 uid라서 "어떤 uid가 몇 점 줬는지"가 보임 | uid는 무작위 문자열이라 이름·이메일과 바로 연결되지 않음(사용자 문서는 본인만 읽기). 완전히 숨기려면 Cloud Functions(서버)로 평균만 따로 계산해야 함 |
| 여러 계정을 만들면 한 곡의 평균을 조작할 수 있음 | 계정마다 1표인 구조라, 구글 계정을 여러 개 쓰는 사람은 막을 수 없음 | App Check(아래), 서버에서 이상 패턴 감지 |
| 플레이리스트 `tracks` 배열 **안쪽 전체**는 검사하지 못함 | 보안 규칙 언어에 반복문이 없어서 배열 원소를 하나씩 검사할 수 없음. 새로 담는 마지막 곡만 검사 | 곡을 배열 대신 하위 컬렉션(`playlists/{id}/tracks/{key}`)으로 바꾸면 곡마다 검사 가능 |
| 두 평점 문서(내 평점 ↔ 곡별 평점)가 항상 짝이 맞는지는 규칙이 보장하지 않음 | 앱은 writeBatch로 항상 같이 쓰지만, 직접 API를 부르는 사람은 한쪽만 쓸 수 있음 | 규칙에 `getAfter()`로 짝 검사 추가 가능(쓰기마다 읽기 1회 과금) |
| 웹 API 키 자체는 공개 | Firebase 웹 앱 구조상 정상. 리퍼러 제한과 보안 규칙으로 보호 | — |
| **HSTS preload는 등록하지 않음** | 처음 방문하는 브라우저의 첫 요청 한 번은 HSTS를 모르는 상태임. preload 목록은 한번 올리면 빼는 데 몇 달이 걸려서 미뤄 둠 | 충분히 운영한 뒤 등록. 그동안은 Always Use HTTPS가 첫 요청을 HTTPS로 넘김 |
| **HSTS 때문에 모든 서브도메인이 HTTPS여야 함** | 서브도메인 포함으로 켰기 때문에, 방문한 적 있는 브라우저는 `*.wonnyoi.com`을 최대 6개월 동안 HTTP로 열지 않음 | 새 서브도메인은 Cloudflare 프록시(주황 구름)를 켜거나 유효한 인증서를 붙여서 만들 것. 끄려면 max-age를 0으로 내리고 기존 기간이 지나길 기다려야 함 |
| **인증서 갱신이 GitHub에 달려 있음** | GitHub가 약 3개월마다 `music.wonnyoi.com` 인증서를 갱신하는데, Cloudflare 프록시 뒤에서는 갱신 확인이 실패할 수 있음. 실패하면 Full (strict) 때문에 사이트가 526 오류가 됨 | 만료 전에 GitHub 저장소 Settings → Pages에서 인증서 상태 확인. 실패하면 DNS의 `music` 레코드를 잠깐 "DNS only"로 바꿔 갱신시킨 뒤 다시 프록시를 켬 |
| 본문 CSP는 여전히 `<meta>`로 전달 | 정책이 HTML 파일 안에 있어야 PR 자동 검사가 고정할 수 있고, 로컬 개발에서도 똑같이 적용됨. 헤더로는 `frame-ancestors`만 추가함 | — |
| WAF 관리 규칙·봇 관리는 무료 플랜 범위 | Cloudflare 무료 플랜은 기본 보호와 속도 제한 규칙 1개까지 | 유료 플랜(관리 규칙 세트, 봇 관리) |
| SRI는 지원 브라우저에서만 강제됨. 구글 로그인 스크립트(`apis.google.com`)는 고정할 수 없음 | import map `integrity`를 모르는 옛 브라우저는 그 목록을 무시함. 구글 로그인 스크립트는 버전 없는 주소라 해시를 고정할 수 없음 | CSP가 경로를 제한하고 Trusted Types가 삽입을 막는 것으로 보완. 그 코드는 Google을 신뢰하는 부분 |
| 배포 직후 최대 10분 동안, 방금 방문했던 사람은 새 HTML과 옛 JS가 섞일 수 있음 | GitHub Pages의 캐시(10분). 보안 설정이 바뀐 배포에서는 화면 일부가 안 뜰 수 있음 | 새로고침하면 해결. 큰 변경은 사용자가 적은 시간에 배포 |

---

## 4. 추가로 할 수 있는 보안 조치 (이번에는 적용하지 않음)

- **Firebase App Check (reCAPTCHA v3)**: 우리 사이트에서 온 정상 요청인지 Google이 확인해 주는 기능. 봇이나 다른 프로그램이 Firestore를 직접 부르는 것을 막을 수 있습니다.
  - 이번에 적용하지 않은 이유: reCAPTCHA 키 발급이 필요하고, 설정을 잘못하면 정상 사용자까지 막혀 발표 직전에 사이트가 멈출 수 있음
  - 적용 순서(나중에): ① reCAPTCHA v3 사이트 키 발급 → ② Firebase 콘솔 App Check에 등록 → ③ 코드에 `initializeAppCheck` 추가(CSP `script-src`에 `https://www.google.com/recaptcha/`·`https://www.gstatic.com/recaptcha/`, `frame-src`에 `https://www.google.com/recaptcha/`, `connect-src`에 `https://content-firebaseappcheck.googleapis.com` 허용, import map에 `firebase-app-check.js` 해시 추가, `tests/contract.test.mjs`의 `EXPECTED_CSP`도 함께) → ④ **모니터링 모드**로 며칠 지켜보며 정상 요청 비율 확인 → ⑤ 문제없으면 Firestore에 **적용(enforce)**
- 평점 짝 검사(`getAfter`) 규칙 추가
- 플레이리스트 곡을 하위 컬렉션으로 바꿔 곡마다 검사
- Cloud Functions로 평균을 서버에서 계산하고 곡별 평점을 비공개로 전환
- **HSTS preload 등록**: 충분히 운영해 본 뒤 Cloudflare에서 max-age를 12개월로 올리고 Preload를 켠 다음 hstspreload.org에 등록
- 전환이 자리 잡으면 Firebase 승인된 도메인과 API 키 리퍼러에서 예전 주소 `ericyoung0222-bot.github.io` 제거
- 지금 할 일: 예전 Last.fm 키 폐기 (코드에서는 지움)
- 과제 종료 후: Firebase 승인된 도메인에서 `localhost` 제거, API 키 리퍼러에서 `http://localhost:5173/*` 제거

---

## 5. 취약점 제보

보안 문제를 발견하면 공개 이슈로 올리지 말고, 저장소의 **Security → Report a vulnerability**(비공개 제보)로 알려 주세요. 재현 방법과 영향을 함께 적어 주시면 확인 후 답변드립니다.
