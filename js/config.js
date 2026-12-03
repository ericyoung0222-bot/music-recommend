// =====================================================================
// 설정 파일: Firebase 설정은 이 파일 한 곳에만 둡니다.
// 아래 'YOUR_...' 자리표시자를 실제 값으로 바꾸세요. (README.md 참고)
// 곡 검색·추천에 쓰는 음악 정보 API(iTunes, ListenBrainz, MusicBrainz)는 키가 필요 없습니다.
//
// ⚠️ 정적 사이트라서 이 파일의 값은 누구나 볼 수 있습니다.
// =====================================================================

// Firebase 콘솔 → 프로젝트 설정 → 내 앱 → SDK 설정 및 구성 → "구성"에 있는 값
export const firebaseConfig = {
  apiKey: 'AIzaSyASOvpKO01Jds5sfS_jesOZvy2OMWPOPxA',
  authDomain: 'my-friend-claude.firebaseapp.com',
  projectId: 'my-friend-claude',
  storageBucket: 'my-friend-claude.firebasestorage.app',
  messagingSenderId: '75165994287',
  appId: '1:75165994287:web:49741b0ec452e412ac65da',
};

// 값이 아직 자리표시자인지 검사 (자리표시자면 기능 대신 "설정 필요" 안내를 보여줌)
function isPlaceholder(value) {
  return typeof value !== 'string' || value.trim() === '' || value.includes('YOUR_');
}

// Firebase 설정이 입력되었는지 확인
export function isFirebaseConfigured() {
  return !isPlaceholder(firebaseConfig.apiKey) && !isPlaceholder(firebaseConfig.projectId);
}
