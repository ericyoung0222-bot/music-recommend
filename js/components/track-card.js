// =====================================================================
// 곡 카드 렌더링 (템플릿: partials/templates.html의 "track-card")
// renderTrackCard(곡, { onAdd, onRemove, meta })
//  - onAdd가 있으면 "플레이리스트에 추가" 버튼 표시
//  - onRemove가 있으면 "목록에서 빼기" 버튼 표시
//  - 별점은 카드 안의 [data-js="card-rating"] 자리에 따로 붙입니다.
// =====================================================================

import { cloneTemplate } from './templates.js';
import { $, setText, setLink, setImage, setState } from '../utils/dom.js';

const DEFAULT_ALBUM_IMAGE = 'assets/default-album.svg';

// 곡 정보 링크로 허용하는 사이트 (호스트 → 링크 글자)
const SOURCE_SITES = {
  'music.apple.com': 'Apple Music',
  'musicbrainz.org': 'MusicBrainz',
  'www.last.fm': 'Last.fm',
  'last.fm': 'Last.fm',
};

// 유튜브 검색 주소 만들기
export function youtubeSearchUrl({ artist, title }) {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(`${artist} ${title}`)}`;
}

// 버튼 연결 (핸들러가 없으면 버튼을 지움)
function bindButton(card, name, handler, track, label) {
  const button = $(name, card);
  if (!button) return;
  if (typeof handler !== 'function') {
    button.remove();
    return;
  }
  button.setAttribute('aria-label', label);
  button.addEventListener('click', () => handler(track, button, card));
}

// 곡 카드 하나 만들기
export function renderTrackCard(track, { onAdd, onRemove, meta } = {}) {
  const card = cloneTemplate('track-card');

  setImage($('card-image', card), track.image, `${track.title} 앨범 이미지`, DEFAULT_ALBUM_IMAGE);
  setText(card, 'card-title', track.title);
  setText(card, 'card-artist', track.artist);

  const metaEl = setText(card, 'card-meta', meta || '');
  if (metaEl) metaEl.hidden = !meta;

  // 곡 정보 링크: 새로 찾은 곡은 Apple Music·MusicBrainz, 예전에 저장한 곡은 Last.fm 주소
  const sourceLink = setLink(card, 'card-lastfm-link', track.url, { hosts: Object.keys(SOURCE_SITES) });
  if (sourceLink && !sourceLink.hidden) {
    const site = SOURCE_SITES[new URL(sourceLink.href).hostname];
    sourceLink.textContent = site;
    sourceLink.setAttribute('aria-label', `${track.title} ${site}에서 보기 (새 창)`);
  }
  const youtubeLink = setLink(card, 'card-youtube-link', youtubeSearchUrl(track), { hosts: ['www.youtube.com'] });
  youtubeLink?.setAttribute('aria-label', `${track.title} 유튜브에서 찾기 (새 창)`);

  bindButton(card, 'card-add', onAdd, track, `${track.title} 플레이리스트에 추가`);
  bindButton(card, 'card-remove', onRemove, track, `${track.title} 목록에서 빼기`);

  return card;
}

// "플레이리스트에 추가" 버튼을 "✓ 추가됨"으로 바꾸기 (added=false면 원래대로)
// 버튼은 계속 눌러서 다른 플레이리스트에도 담을 수 있음. 원래 문구는 템플릿의 것을 그대로 기억해 둠
const addButtonText = new WeakMap();
export function setCardAdded(card, track, added) {
  const button = $('card-add', card);
  if (!button) return;
  if (!addButtonText.has(button)) addButtonText.set(button, button.textContent);
  setState(button, 'is-added', Boolean(added));
  button.textContent = added ? '✓ 추가됨' : addButtonText.get(button);
  button.setAttribute('aria-label', added
    ? `${track.title} 플레이리스트에 추가됨 (다른 플레이리스트에도 추가)`
    : `${track.title} 플레이리스트에 추가`);
}

// 카드 안의 별점 자리 찾기
export function getRatingSlot(card) {
  return $('card-rating', card);
}
