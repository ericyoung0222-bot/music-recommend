// =====================================================================
// 음악 정보 API 래퍼 (모두 무료·키 없음, 브라우저에서 바로 호출)
//  - 곡 검색, 가수 인기곡, 앨범 이미지: Apple iTunes Search API
//  - 곡 → MusicBrainz ID: ListenBrainz Labs (acr-lookup)
//  - 비슷한 곡, 비슷한 가수: ListenBrainz Labs (similar-recordings, similar-artists)
//  - 가수 → MusicBrainz ID: MusicBrainz 검색 API (비슷한 가수를 찾을 때만)
//  - 비슷한 곡의 앨범 이미지: Cover Art Archive
// 2026년 12월 1일부터 Last.fm API가 키 주인의 Pro(유료) 구독을 요구해서 옮겼습니다.
//
// 모든 곡은 { key, title, artist, url, image } 형태로 돌려줍니다.
// 같은 요청은 sessionStorage에 캐시해서 다시 보내지 않습니다. (탭을 닫으면 사라짐)
// =====================================================================

import { makeTrackKey } from './utils/track-key.js';

const ITUNES_SEARCH = 'https://itunes.apple.com/search';
const LB_LABS = 'https://labs.api.listenbrainz.org/';
const MB_API = 'https://musicbrainz.org/ws/2/';
const CACHE_PREFIX = 'music:v1:';

// 한국 스토어(KR)는 검색 API 결과가 늘 비어 있어서 미국 스토어를 씀 (국내곡도 대부분 있음, 제목은 영어 표기일 수 있음)
const ITUNES_COUNTRY = 'US';

// ListenBrainz Labs가 공개해 둔 계산 방식 이름 (청취 기록에서 함께 들은 곡·가수를 셈)
const SIMILAR_RECORDINGS_ALGORITHM = 'session_based_days_9000_session_300_contribution_5_threshold_15_limit_50_skip_30';
const SIMILAR_ARTISTS_ALGORITHM = 'session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30';

const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// 진행 중인 같은 요청은 한 번만 보내기 위한 표
const inFlight = new Map();

// 가수 이름 → MusicBrainz ID (이 페이지에서 한 번 찾은 것은 기억)
const artistIds = new Map();

// 음악 정보 에러 (code: 'NETWORK', 'RATE', 'BUSY', 'BAD_RESPONSE' 또는 HTTP 상태 번호)
export class MusicApiError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'MusicApiError';
    this.code = code;
  }
}

// 에러를 사용자에게 보여줄 한국어 문장으로 바꿈
export function getMusicErrorMessage(error) {
  switch (error?.code) {
    case 'NETWORK':
      return '인터넷 연결을 확인해 주세요. 음악 정보 서비스에 연결하지 못했어요.';
    case 'RATE':
      return '짧은 시간에 요청이 너무 많았어요. 1분쯤 뒤에 다시 시도해 주세요.';
    case 'BUSY':
      return '음악 정보 서비스가 잠시 바빠요. 잠시 후 다시 시도해 주세요.';
    default:
      return '음악 정보를 가져오지 못했어요. 잠시 후 다시 시도해 주세요.';
  }
}

/* ---------- 캐시 ---------- */

// sessionStorage에서 캐시 읽기 (실패해도 조용히 null)
function readCache(key) {
  try {
    const raw = window.sessionStorage.getItem(key);
    const value = raw ? JSON.parse(raw) : null;
    return value && typeof value === 'object' ? value : null; // 저장소 값이 이상하면 무시하고 다시 요청
  } catch {
    return null;
  }
}

// sessionStorage에 캐시 저장 (용량 초과 등은 무시)
// 저장 공간(탭마다 약 5MB)이 차면 음악 정보 캐시만 비우고 한 번 더 시도
// (그대로 두면 고른 곡 목록 같은 더 중요한 값도 저장되지 않음)
function writeCache(key, value) {
  let json;
  try {
    json = JSON.stringify(value);
    window.sessionStorage.setItem(key, json);
  } catch {
    try {
      Object.keys(window.sessionStorage)
        .filter((k) => k.startsWith(CACHE_PREFIX) || k.startsWith('lastfm:'))
        .forEach((k) => window.sessionStorage.removeItem(k));
      if (json) window.sessionStorage.setItem(key, json);
    } catch {
      /* 캐시는 없어도 동작에 문제 없음 */
    }
  }
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/* ---------- 요청 ---------- */

// JSON 한 번 받기 (캐시 → 진행 중 요청 공유 → 실제 요청 순서)
// 헤더는 Accept만 보냄 (브라우저가 사전 요청(preflight) 없이 바로 보낼 수 있는 단순 요청)
async function requestJson(url) {
  const cacheKey = CACHE_PREFIX + url;
  const cached = readCache(cacheKey);
  if (cached) return cached;
  if (inFlight.has(cacheKey)) return inFlight.get(cacheKey);

  const request = (async () => {
    let response;
    try {
      response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
    } catch {
      throw new MusicApiError('네트워크 오류', 'NETWORK');
    }
    // iTunes는 요청이 많으면 403, 다른 곳은 429로 막음. 503·502·504는 서버가 바쁨
    if (response.status === 403 || response.status === 429) throw new MusicApiError(`HTTP ${response.status}`, 'RATE');
    if ([502, 503, 504].includes(response.status)) throw new MusicApiError(`HTTP ${response.status}`, 'BUSY');
    if (!response.ok) throw new MusicApiError(`HTTP ${response.status}`, response.status);

    let data = null;
    try {
      data = await response.json();
    } catch {
      /* 아래에서 처리 */
    }
    if (!data || typeof data !== 'object') throw new MusicApiError('응답 형식이 달라요', 'BAD_RESPONSE');
    writeCache(cacheKey, data);
    return data;
  })();

  inFlight.set(cacheKey, request);
  try {
    return await request;
  } finally {
    inFlight.delete(cacheKey);
  }
}

// iTunes 검색 API는 접속 주소마다 1분에 20번쯤까지만 받고, 넘으면 한동안 막습니다.
// 그래서 꼭 필요하지 않은 호출(가수 인기곡·이미지 보충)은 1분에 14번이 넘으면 건너뜁니다.
// 곡 검색(essential)은 항상 보냅니다. 캐시에 있는 요청은 세지 않습니다.
const ITUNES_WINDOW_MS = 60000;
const ITUNES_SOFT_LIMIT = 14;
const itunesCalls = [];

function itunesBudgetLeft() {
  const now = Date.now();
  while (itunesCalls.length && now - itunesCalls[0] > ITUNES_WINDOW_MS) itunesCalls.shift();
  return ITUNES_SOFT_LIMIT - itunesCalls.length;
}

// 건너뛰면 null
async function itunesSearch(params, { essential = false } = {}) {
  const url = `${ITUNES_SEARCH}?${new URLSearchParams({
    media: 'music', entity: 'song', country: ITUNES_COUNTRY, ...params,
  })}`;
  if (!readCache(CACHE_PREFIX + url)) {
    if (!essential && itunesBudgetLeft() <= 0) return null;
    itunesCalls.push(Date.now());
  }
  return requestJson(url);
}

// MusicBrainz는 접속 주소마다 1초에 1번까지만 받습니다. 요청을 한 줄로 세워 1.1초 간격으로 보내고,
// 바쁘다는 응답(503)이면 1.5초 뒤 한 번만 다시 시도합니다.
let mbQueue = Promise.resolve();
let mbLastAt = 0;

function musicBrainzRequest(url) {
  if (readCache(CACHE_PREFIX + url)) return requestJson(url);
  const run = mbQueue.then(async () => {
    const attempt = async () => {
      const wait = mbLastAt + 1100 - Date.now();
      if (wait > 0) await sleep(wait);
      try {
        return await requestJson(url);
      } finally {
        mbLastAt = Date.now();
      }
    };
    try {
      return await attempt();
    } catch (error) {
      if (error?.code !== 'BUSY') throw error;
      await sleep(1500);
      return attempt();
    }
  });
  mbQueue = run.catch(() => {});
  return run;
}

/* ---------- 정리 도구 ---------- */

// 값이 배열이 아니면 배열로
function toArray(value) {
  if (Array.isArray(value)) return value;
  return value ? [value] : [];
}

const clean = (text) => String(text ?? '').trim();

// 비교용: 소문자, 글자·숫자만
function compact(text) {
  return String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

// 제목에서 괄호 안 내용과 " - Remastered" 같은 꼬리를 뗌 (MusicBrainz에서 다시 찾아볼 때)
function plainTitle(title) {
  return clean(String(title ?? '').replace(/\s*[([][^)\]]*[)\]]/g, ' ').replace(/\s+-\s+.*$/, '').replace(/\s+/g, ' '));
}

// iTunes 앨범 이미지를 300px로 (기본 100px은 카드에서 흐림)
function itunesArtwork(url) {
  const value = clean(url);
  return value ? value.replace(/\/\d+x\d+bb\.(jpg|png)$/i, '/300x300bb.$1') : '';
}

// Cover Art Archive 앨범 이미지 주소 (250px 썸네일)
function coverArtUrl(releaseMbid, caaId) {
  const release = String(releaseMbid ?? '');
  const id = String(caaId ?? '');
  return MBID.test(release) && /^\d{1,20}$/.test(id) ? `https://coverartarchive.org/release/${release}/${id}-250.jpg` : '';
}

// iTunes 곡 데이터를 우리 형식으로
function fromItunes(raw) {
  const title = clean(raw?.trackName);
  const artist = clean(raw?.artistName);
  return {
    key: makeTrackKey(artist, title),
    title,
    artist,
    url: clean(raw?.trackViewUrl), // music.apple.com
    image: itunesArtwork(raw?.artworkUrl100),
  };
}

// ListenBrainz 곡 데이터를 우리 형식으로
function fromListenBrainz(raw) {
  const title = clean(raw?.recording_name);
  const artist = clean(raw?.artist_credit_name);
  const mbid = String(raw?.recording_mbid ?? '');
  return {
    key: makeTrackKey(artist, title),
    title,
    artist,
    url: MBID.test(mbid) ? `https://musicbrainz.org/recording/${mbid}` : '',
    image: coverArtUrl(raw?.caa_release_mbid, raw?.caa_id),
  };
}

// 제목과 가수가 모두 있는 곡만 남기고, 같은 곡은 하나만
function cleanTracks(tracks) {
  const seen = new Set();
  return tracks.filter((track) => {
    if (!track.title || !track.artist || seen.has(track.key)) return false;
    seen.add(track.key);
    return true;
  });
}

// iTunes 결과 중 노래만
function itunesSongs(data) {
  return toArray(data?.results).filter((item) => item?.kind === 'song').map(fromItunes);
}

/* ---------- 곡 검색 ---------- */

// 곡 검색 (자동완성용, 최대 limit개)
// - 제목만, "곡 제목 가수", "가수 곡 제목" 모두 됨 (iTunes가 제목·가수를 함께 찾음)
// - 결과가 없으면 앞이나 뒤 한 단어를 빼고 한 번씩 더 찾음 (예: "아이유 밤편지" → "밤편지")
// - 검색어에 제목과 가수가 "모두" 들어 있는 곡만 앞으로, 나머지는 iTunes 순서(인기·관련도) 그대로
//   (제목만 맞는 곡을 올리면 "밤편지" 검색에서 커버곡이 원곡 "Through the Night - IU"보다 앞에 옴)
export async function searchTracks(query, limit = 8) {
  const q = clean(query).replace(/\s+/g, ' ');
  if (!q) return [];
  const words = q.split(' ');
  const terms = [q];
  if (words.length >= 2) terms.push(words.slice(1).join(' '), words.slice(0, -1).join(' '));

  let tracks = [];
  for (const term of terms) {
    // 앞 검색에 결과가 있으면 더 보내지 않음
    tracks = cleanTracks(itunesSongs(await itunesSearch({ term, limit: '25' }, { essential: true })));
    if (tracks.length) break;
  }

  const qc = compact(q);
  const matchScore = (t) => {
    const title = compact(t.title);
    const artist = compact(t.artist);
    return title && artist && qc.includes(title) && qc.includes(artist) ? 1 : 0;
  };
  return tracks
    .map((track, index) => ({ track, index, score: matchScore(track) }))
    .sort((a, b) => (b.score - a.score) || (a.index - b.index))
    .slice(0, limit)
    .map(({ track }) => track);
}

/* ---------- MusicBrainz ID 찾기 ---------- */

function rememberArtistIds(name, ids) {
  const id = toArray(ids).find((value) => MBID.test(String(value)));
  if (id && compact(name)) artistIds.set(compact(name), id);
}

// 가수 + 제목 → MusicBrainz 곡 정보 (못 찾으면 null)
// iTunes 표기와 MusicBrainz 표기가 다를 수 있어 괄호를 뗀 제목으로 한 번 더 찾음
async function lookupRecording(artist, title) {
  const tries = [title];
  const plain = plainTitle(title);
  if (plain && plain !== title) tries.push(plain);
  for (const name of tries) {
    // 앞에서 찾으면 더 보내지 않음
    const data = await requestJson(`${LB_LABS}acr-lookup/json?${new URLSearchParams({ artist_credit_name: artist, recording_name: name })}`);
    const hit = toArray(data).find((row) => MBID.test(String(row?.recording_mbid ?? '')));
    if (hit) {
      rememberArtistIds(artist, hit.artist_mbids);
      return hit;
    }
  }
  return null;
}

// MusicBrainz 가수 검색: 이름이나 별칭이 똑같은 가수, 없으면 검색 점수가 높은(90 이상) 첫 결과
async function artistIdFromSearch(artist) {
  const key = compact(artist);
  const quoted = clean(artist).replace(/["\\]/g, ' ');
  const data = await musicBrainzRequest(`${MB_API}artist?${new URLSearchParams({ query: `artist:"${quoted}"`, fmt: 'json', limit: '5' })}`);
  const list = toArray(data?.artists);
  const exact = list.find((item) => compact(item?.name) === key || toArray(item?.aliases).some((alias) => compact(alias?.name) === key));
  const pick = exact ?? (Number(list[0]?.score) >= 90 ? list[0] : null);
  return MBID.test(String(pick?.id ?? '')) ? pick.id : null;
}

// 대신 찾는 방법: 그 가수의 iTunes 인기곡을 MusicBrainz에서 찾아 가수 ID를 얻음
// (MusicBrainz가 바빠서(503) 못 찾을 때가 잦음. 인기곡 목록은 같은 추천에서 어차피 쓰므로 iTunes 요청이 늘지 않음)
async function artistIdFromTopTracks(artist) {
  const key = compact(artist);
  const tracks = (await getArtistTopTracks(artist, 3).catch(() => [])).filter((track) => compact(track.artist) === key);
  for (const track of tracks.slice(0, 2)) {
    // 앞에서 찾으면 더 보내지 않음
    const hit = await lookupRecording(track.artist, track.title).catch(() => null);
    const ids = toArray(hit?.artist_mbids).filter((value) => MBID.test(String(value)));
    if (ids.length === 1) return ids[0]; // 여러 가수가 함께 부른 곡이면 누가 누구인지 알 수 없어서 넘어감
  }
  return null;
}

// 가수 이름 → MusicBrainz ID (못 찾으면 null)
async function lookupArtistId(artist) {
  const key = compact(artist);
  if (!key) return null;
  if (artistIds.has(key)) return artistIds.get(key);
  let id = null;
  try {
    id = await artistIdFromSearch(artist);
  } catch {
    id = null; // 바쁨·네트워크 오류: 아래 방법으로 한 번 더
  }
  if (!id) id = await artistIdFromTopTracks(artist);
  if (id) artistIds.set(key, id);
  return id;
}

/* ---------- 추천에 쓰는 정보 ---------- */

// 비슷한 곡 (match: 0~1 사이 유사도, 가장 비슷한 곡이 1)
// MusicBrainz에서 곡을 못 찾으면 빈 목록 (추천 쪽에서 가수 기준으로 보충)
export async function getSimilarTracks(artist, title, limit = 50) {
  const hit = await lookupRecording(artist, title);
  if (!hit) return [];
  const data = await requestJson(`${LB_LABS}similar-recordings/json?${new URLSearchParams({
    recording_mbids: hit.recording_mbid, algorithm: SIMILAR_RECORDINGS_ALGORITHM,
  })}`);
  const rows = toArray(data).filter((row) => row && typeof row === 'object' && row.recording_mbid !== hit.recording_mbid);
  const top = Math.max(0, ...rows.map((row) => Number(row.score) || 0));
  if (top <= 0) return [];
  return cleanTracks(rows.map((row) => ({ ...fromListenBrainz(row), match: (Number(row.score) || 0) / top })))
    .slice(0, limit);
}

// 비슷한 가수 (match: 0~1 사이 유사도, 가장 비슷한 가수가 1)
export async function getSimilarArtists(artist, limit = 5) {
  const id = await lookupArtistId(artist);
  if (!id) return [];
  const data = await requestJson(`${LB_LABS}similar-artists/json?${new URLSearchParams({
    artist_mbids: id, algorithm: SIMILAR_ARTISTS_ALGORITHM,
  })}`);
  const rows = toArray(data).filter((row) => clean(row?.name));
  const top = Math.max(0, ...rows.map((row) => Number(row.score) || 0));
  if (top <= 0) return [];
  rows.forEach((row) => rememberArtistIds(row.name, [row.artist_mbid]));
  return rows.slice(0, limit).map((row) => ({ name: clean(row.name), match: (Number(row.score) || 0) / top }));
}

// 가수의 인기곡 (iTunes 검색 순서 = 인기·관련도 순)
// 그 가수의 곡만 남김 (이름이 같거나 포함: "Daft Punk, Pharrell Williams & Nile Rodgers"는 Daft Punk의 곡)
export async function getArtistTopTracks(artist, limit = 3) {
  const want = compact(artist);
  if (!want) return [];
  const data = await itunesSearch({ term: clean(artist), attribute: 'artistTerm', limit: String(Math.max(10, limit * 4)) });
  if (!data) return [];
  return cleanTracks(itunesSongs(data))
    .filter((track) => compact(track.artist).includes(want))
    .slice(0, limit)
    .map((track, index) => ({ ...track, popularity: 1000 - index }));
}

// 곡의 앨범 이미지와 링크 (앨범 이미지가 없는 추천곡에만 씀, 못 찾거나 건너뛰면 null)
export async function getTrackInfo(artist, title) {
  const want = compact(artist);
  const data = await itunesSearch({ term: `${clean(artist)} ${plainTitle(title) || clean(title)}`, limit: '5' });
  if (!data) return null;
  const hit = itunesSongs(data).find((track) => want && compact(track.artist).includes(want) && track.image);
  return hit ? { image: hit.image, url: hit.url } : null;
}
