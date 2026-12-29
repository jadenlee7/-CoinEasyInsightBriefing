// src/coin-logos.js
// ==================
// 공식 코인 로고 해석 및 수집기 (브리핑 카드 전 섹션 100% 공식 로고 지원)
//
// 우선순위:
// 1. 로컬 번들 공식 PNG (coineasy_brand/assets/coins/*.png) — 프로젝트명 일치 검증 포함
// 2. 원천별 공식 로고 URL 수집 (데이터 수집 단계에서만 호출, 렌더 단계는 완전 오프라인):
//    - Upbit 원화 거래대금 상위: https://static.upbit.com/logos/{SYMBOL}.png (실패 시 CoinGecko 공식 검색 폴백)
//    - CoinGecko 시세 / 트렌딩: API 응답의 공식 이미지 URL (coin.image / item.large / item.small / item.thumb)
// 3. 수집된 바이너리는 매직 바이트(PNG/JPEG/WEBP/GIF) 검증 후 data URI로 임베드

import { existsSync } from 'fs';
import path from 'path';

const MAX_LOGO_BYTES = 512 * 1024;
const CACHE_LIMIT = 256;
const _logoDataUriCache = new Map();

// 로컬 번들된 38종 공식 로고의 정규 프로젝트명 별칭 (동명이인 티커 오매칭 방지)
const CANONICAL_BUNDLED_NAMES = Object.freeze({
  aave: ['aave', '에이브'],
  ada: ['cardano', '에이다', '카르다노'],
  aero: ['aerodrome', 'aerodrome finance', '에어로드롬'],
  algo: ['algorand', '알고랜드'],
  apt: ['aptos', '앱토스'],
  arb: ['arbitrum', '아비트럼'],
  arkm: ['arkham', '아캄'],
  atom: ['cosmos', 'cosmos hub', '코스모스'],
  avax: ['avalanche', '아발란체'],
  axs: ['axie infinity', '엑시인피니티', '엑시 인피니티'],
  bch: ['bitcoin cash', '비트코인캐시', '비트코인 캐시'],
  bera: ['berachain', '베라체인'],
  bnb: ['bnb', 'bnb chain', 'binance coin', '비앤비'],
  bora: ['bora', '보라'],
  btc: ['bitcoin', '비트코인'],
  chz: ['chiliz', '칠리즈'],
  comp: ['compound', '컴파운드'],
  crv: ['curve', 'curve dao', 'curve dao token', '커브'],
  ctc: ['creditcoin', '크레딧코인'],
  doge: ['dogecoin', '도지코인'],
  dot: ['polkadot', '폴카닷'],
  ena: ['ethena', '에테나'],
  ens: ['ethereum name service', 'ens', '이더리움네임서비스'],
  etc: ['ethereum classic', '이더리움클래식', '이더리움 클래식'],
  eth: ['ethereum', '이더리움'],
  fil: ['filecoin', '파일코인'],
  grt: ['the graph', '더그래프'],
  hbar: ['hedera', '헤데라'],
  home: ['home', 'home token', '홈'],
  hype: ['hyperliquid', '하이퍼리퀴드'],
  icp: ['internet computer', '인터넷컴퓨터'],
  imx: ['immutable', '이뮤터블'],
  inj: ['injective', '인젝티브'],
  jup: ['jupiter', '주피터'],
  kaia: ['kaia', '카이아'],
  ldo: ['lido', 'lido dao', '라이도'],
  link: ['chainlink', '체인링크'],
  mana: ['decentraland', '디센트럴랜드'],
  mbx: ['marblex', '마브렉스'],
  mina: ['mina', 'mina protocol', '미나'],
  magma: ['magma', '마그마'],
  mnt: ['mantle', '맨틀'],
  morpho: ['morpho', '모포'],
  near: ['near', 'near protocol', '니어', '니어프로토콜'],
  nxpc: ['nexpace', 'maplestory universe', '메이플스토리 유니버스', '넥스페이스'],
  ondo: ['ondo', 'ondo finance', '온도', '온도파이낸스'],
  op: ['optimism', '옵티미즘'],
  pearl: ['pearl', '펄'],
  pendle: ['pendle', '펜들'],
  pengu: ['pudgy penguins', '퍼지펭귄', '퍼지 펭귄'],
  pepe: ['pepe', '페페'],
  pol: ['polygon', 'polygon ecosystem token', '폴리곤'],
  pump: ['pump.fun', 'pump', '펌프펀'],
  pyth: ['pyth', 'pyth network', '피스', '피스 네트워크'],
  ray: ['raydium', '레이디움'],
  render: ['render', 'render network', '렌더'],
  sand: ['the sandbox', '샌드박스', '더샌드박스'],
  sei: ['sei', '세이'],
  shib: ['shiba inu', '시바이누', '시바 이누'],
  sol: ['solana', '솔라나'],
  stx: ['stacks', '스택스'],
  sui: ['sui', '수이'],
  syrup: ['maple', 'maple finance', 'syrup', '시럽'],
  tao: ['bittensor', '비트텐서'],
  theta: ['theta', 'theta network', '쎄타', '쎄타토큰'],
  tia: ['celestia', '셀레스티아'],
  ton: ['toncoin', 'the open network', '톤', '톤코인'],
  trump: ['official trump', 'trump', '오피셜트럼프', '트럼프'],
  trx: ['tron', '트론'],
  uni: ['uniswap', '유니스왑'],
  usd1: ['usd1', 'world liberty financial usd'],
  usdc: ['usdc', 'usd coin', '유에스디코인'],
  usde: ['ethena usde', 'usde'],
  usdt: ['tether', 'tether usdt', '테더'],
  vet: ['vechain', '비체인'],
  virtual: ['virtuals protocol', 'virtual protocol', '버추얼프로토콜', '버추얼 프로토콜'],
  vvv: ['venice token', 'venice', 'vvv'],
  wemix: ['wemix', '위믹스'],
  wif: ['dogwifhat', '도그위프햇'],
  wld: ['worldcoin', 'world', '월드코인'],
  wlfi: ['world liberty financial', '월드 리버티 파이낸셜'],
  xlm: ['stellar', '스텔라', '스텔라루멘'],
  xrp: ['xrp', 'ripple', '엑스알피', '리플'],
  zec: ['zcash', '지캐시'],
  zk: ['zksync', '지케이싱크'],
  zro: ['layerzero', '레이어제로'],
});

function normName(v) {
  return String(v || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function resolveUpbitLogoUrl(symbol) {
  const clean = String(symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!clean) return null;
  return `https://static.upbit.com/logos/${clean}.png`;
}

/**
 * 로컬 번들 공식 코인 로고 파일명 반환 (없거나 다른 프로젝트 동명이인 티커면 null)
 */
export function resolveBundledCoinLogoFile(symbol, projectName, brandDir) {
  if (!symbol || symbol === '--' || !brandDir) return null;
  const safe = String(symbol).trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!safe) return null;
  const fname = `${safe}.png`;
  if (!existsSync(path.join(brandDir, 'assets', 'coins', fname))) return null;

  const candidateName = normName(projectName);
  if (!candidateName || candidateName === safe) return fname;

  const aliases = CANONICAL_BUNDLED_NAMES[safe];
  if (!aliases) return fname;
  const matched = aliases.some(alias =>
    candidateName === alias
    || candidateName.includes(alias)
    || alias.includes(candidateName)
  );
  return matched ? fname : null;
}

/**
 * 바이너리 매직 바이트로 안전한 래스터 이미지 MIME 판별 (SVG/HTML 제외)
 */
export function detectImageMime(buf) {
  if (!buf || buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // GIF: GIF87a / GIF89a
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    return 'image/gif';
  }
  // WEBP: RIFF....WEBP
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46
    && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

function setCachedLogo(url, dataUri) {
  if (_logoDataUriCache.size >= CACHE_LIMIT) {
    const oldest = _logoDataUriCache.keys().next().value;
    if (oldest !== undefined) _logoDataUriCache.delete(oldest);
  }
  _logoDataUriCache.set(url, dataUri);
}

export function isValidLogoDataUri(uri) {
  return typeof uri === 'string'
    && /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(uri);
}

export async function fetchOfficialLogoDataUri(url, options = {}) {
  if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null;
  const useCache = options.cache !== false;
  if (useCache && _logoDataUriCache.has(url)) {
    return _logoDataUriCache.get(url);
  }
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs || 8000;

  try {
    const res = await fetchImpl(url, {
      headers: {
        Accept: 'image/png,image/webp,image/jpeg,image/*;q=0.8',
        'User-Agent': 'CoinEasyBriefingBot/1.0',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res?.ok) return null;
    const ab = await res.arrayBuffer();
    const buf = Buffer.from(ab);
    if (!buf.length || buf.length > MAX_LOGO_BYTES) return null;
    const mime = detectImageMime(buf);
    if (!mime) return null;
    const dataUri = `data:${mime};base64,${buf.toString('base64')}`;
    if (useCache) setCachedLogo(url, dataUri);
    return dataUri;
  } catch {
    return null;
  }
}

async function searchCoinGeckoLogoUrl(symbol, englishName, options = {}) {
  const cleanSym = String(symbol || '').trim().toUpperCase();
  if (!cleanSym) return null;
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs || 8000;
  const queries = [englishName, cleanSym].map(q => String(q || '').trim()).filter(Boolean);
  const uniqueQueries = [...new Set(queries)];

  for (const rawQ of uniqueQueries) {
    try {
      const q = encodeURIComponent(rawQ);
      const res = await fetchImpl(`https://api.coingecko.com/api/v3/search?query=${q}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res?.ok) continue;
      const body = await res.json();
      const coins = Array.isArray(body?.coins) ? body.coins : [];
      const targetName = normName(englishName);
      const exactNameAndSym = targetName
        ? coins.find(c => String(c.symbol || '').toUpperCase() === cleanSym && normName(c.name) === targetName)
        : null;
      const exactSym = coins.find(c => String(c.symbol || '').toUpperCase() === cleanSym);
      const picked = exactNameAndSym || exactSym;
      const url = picked?.large || picked?.small || picked?.thumb || null;
      if (url) return url;
    } catch {
      // try next query
    }
  }
  return null;
}

/**
 * 카드에 노출되는 모든 종목(주요 5종 · 업비트 원화 거래대금 TOP 3 · 트렌딩 TOP 5)에 대해
 * 로컬 번들 로고가 없는 경우 원천 공식 로고를 수집해 logoDataUri를 채운다.
 */
export async function hydrateOfficialCoinLogos(data, options = {}) {
  if (!data || typeof data !== 'object') return data;
  const brandDir = options.brandDir ?? null;

  const tasks = [];

  // 1) 주요 코인 시세 (market)
  if (Array.isArray(data.market)) {
    for (const coin of data.market) {
      if (!coin || isValidLogoDataUri(coin.logoDataUri)) continue;
      if (brandDir && resolveBundledCoinLogoFile(coin.symbol, coin.name, brandDir)) continue;
      tasks.push((async () => {
        const primaryUrl = coin.logoUrl || resolveUpbitLogoUrl(coin.symbol);
        const uri = await fetchOfficialLogoDataUri(primaryUrl, options);
        if (uri) coin.logoDataUri = uri;
      })());
    }
  }

  // 2) 업비트 원화 거래대금 상위 (upbitVolume.rows)
  if (Array.isArray(data.upbitVolume?.rows)) {
    for (const row of data.upbitVolume.rows) {
      if (!row || isValidLogoDataUri(row.logoDataUri)) continue;
      if (brandDir && resolveBundledCoinLogoFile(row.symbol, row.english || row.korean, brandDir)) continue;
      tasks.push((async () => {
        const upbitUrl = row.logoUrl || resolveUpbitLogoUrl(row.symbol);
        let uri = await fetchOfficialLogoDataUri(upbitUrl, options);
        if (!uri) {
          const cgUrl = await searchCoinGeckoLogoUrl(row.symbol, row.english, options);
          if (cgUrl) uri = await fetchOfficialLogoDataUri(cgUrl, options);
        }
        if (uri) row.logoDataUri = uri;
      })());
    }
  }

  // 3) 트렌딩 코인 (trending 상위 5종)
  if (Array.isArray(data.trending)) {
    for (const item of data.trending.slice(0, 5)) {
      if (!item || isValidLogoDataUri(item.logoDataUri)) continue;
      if (brandDir && resolveBundledCoinLogoFile(item.symbol, item.name, brandDir)) continue;
      tasks.push((async () => {
        let uri = await fetchOfficialLogoDataUri(item.logoUrl, options);
        if (!uri) {
          const cgUrl = await searchCoinGeckoLogoUrl(item.symbol, item.name, options);
          if (cgUrl) uri = await fetchOfficialLogoDataUri(cgUrl, options);
        }
        if (uri) item.logoDataUri = uri;
      })());
    }
  }

  // 4) 국내 원화 거래대금 보조 폴백 (korea.volumeTop10 상위 3종)
  if (Array.isArray(data.korea?.volumeTop10)) {
    for (const row of data.korea.volumeTop10.slice(0, 3)) {
      if (!row || isValidLogoDataUri(row.logoDataUri)) continue;
      if (brandDir && resolveBundledCoinLogoFile(row.symbol, row.english || row.korean, brandDir)) continue;
      tasks.push((async () => {
        const upbitUrl = row.logoUrl || resolveUpbitLogoUrl(row.symbol);
        let uri = await fetchOfficialLogoDataUri(upbitUrl, options);
        if (!uri) {
          const cgUrl = await searchCoinGeckoLogoUrl(row.symbol, row.english, options);
          if (cgUrl) uri = await fetchOfficialLogoDataUri(cgUrl, options);
        }
        if (uri) row.logoDataUri = uri;
      })());
    }
  }

  await Promise.allSettled(tasks);
  return data;
}
