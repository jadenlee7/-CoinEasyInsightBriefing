// src/brand-card.js
// ==================
// CoinEasy 브랜드 v3.2 카드 렌더러 (2026.12 Brand GuideBook)
// 메인 오렌지 #FF6A00 · 서브 오렌지 #FF8A1F(상단 바·키커만) · 크림 #FFF8F0 · 잉크 #1A1714 · EN UTC 통일
// 다이제스트 카드는 coineasy_brand/templates/digest_v2.html.j2 를
// nunjucks로 렌더 → headless chromium(puppeteer-core)으로 1080×1350 PNG 캡처.
// korea_card.html.j2 는 kimchi 등 레거시 브랜치용으로 보존.
// 기존 figma-banner/canvas-banner 렌더러 및 kimchi 등 레거시 브랜치는 무수정 보존.

import { existsSync } from 'fs';
import { readFile, writeFile, mkdir, rm } from 'fs/promises';
import path from 'path';
import os from 'os';
import { fileURLToPath, pathToFileURL } from 'url';
import nunjucks from 'nunjucks';
import {
  hydrateOfficialCoinLogos,
  isValidLogoDataUri,
  resolveBundledCoinLogoFile,
} from './coin-logos.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MINUS = '−'; // U+2212 true minus sign (Brand GuideBook B2)

// ─── 경로 해석 ─────────────────────────────────────────
// 프로덕션(/app)에서는 Dockerfile이 coineasy_brand를 /app/coineasy_brand로 복사.
// 개발 환경에서는 레포 루트의 coineasy_brand를 상대 경로로 탐색.
export function resolveBrandDir() {
  const candidates = [
    process.env.COINEASY_BRAND_DIR,
    path.resolve(__dirname, '../coineasy_brand'),
    path.resolve(__dirname, '../../../coineasy_brand'),
    '/app/coineasy_brand',
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(path.join(c, 'templates', 'digest_v2.html.j2'))
      || existsSync(path.join(c, 'templates', 'korea_card.html.j2'))) return c;
  }
  return null;
}

function resolveCoinLogoFile(symbol, brandDir) {
  if (!symbol || symbol === '--' || !brandDir) return null;
  const safe = String(symbol).toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!safe) return null;
  const fname = `${safe}.png`;
  return existsSync(path.join(brandDir, 'assets', 'coins', fname)) ? fname : null;
}

function coinMonogram(symbol) {
  const clean = String(symbol || '--').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return (clean || '--').slice(0, 4);
}

export function coinDisplayName(symbol, name) {
  const ticker = String(symbol || '').trim().toUpperCase();
  const label = String(name || '').trim();
  if (!label) return '';
  if (label.toUpperCase() === ticker || label.toUpperCase() === `$${ticker}`) return '';
  return label;
}

// 시스템 chromium 경로 (로컬 개발 폴백). 프로덕션은 아래 @sparticuz/chromium 사용.
function resolveChromium() {
  const candidates = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/local/bin/google-chrome',
    '/usr/bin/google-chrome',
    '/opt/pw-browsers/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

// 시스템 chromium 폴백용 인자 세트 (로컬 개발). 프로덕션은 sparticuz.args를 사용.
const LOCAL_CHROMIUM_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--force-color-profile=srgb',
  '--font-render-hinting=none',
];

async function resolveLaunch() {
  const override = process.env.COINEASY_CHROMIUM_PATH;
  if (override && existsSync(override)) {
    return { executablePath: override, args: LOCAL_CHROMIUM_ARGS, headless: true, source: `override:${override}` };
  }
  try {
    const { default: sparticuz } = await import('@sparticuz/chromium');
    const exePath = await sparticuz.executablePath();
    if (exePath && existsSync(exePath)) {
      return {
        executablePath: exePath,
        args: sparticuz.args,
        headless: sparticuz.headless ?? 'shell',
        source: 'sparticuz',
      };
    }
  } catch (e) {
    console.warn(`[brand-card] @sparticuz/chromium 사용 불가, 시스템 chromium 폴백: ${e.message}`);
  }
  const sys = resolveChromium();
  if (sys) return { executablePath: sys, args: LOCAL_CHROMIUM_ARGS, headless: true, source: `system:${sys}` };
  return null;
}

// ─── 포맷 헬퍼 ─────────────────────────────────────────
function fmtPriceEn(v) {
  const n = parseFloat(v);
  if (isNaN(n)) return '$--';
  if (n >= 1000) return `$${Math.round(n).toLocaleString('en-US')}`;
  if (n >= 1) return `$${n.toFixed(2)}`;
  return `$${n.toFixed(4)}`;
}

// 한국어 가격 형식 B. 1만 달러 이상은 '5만 9,521달러', 1천 이상은 '1,651달러',
// 1달러 이상은 소수 둘째 자리, 그 미만은 소수 넷째 자리.
export function fmtUsdKo(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '--';
  const sign = n < 0 ? MINUS : '';
  const abs = Math.abs(n);
  const roundedInt = Math.round(abs);
  if (abs >= 10000 || (abs >= 1000 && roundedInt >= 10000)) {
    const eok = Math.floor(roundedInt / 100_000_000);
    const man = Math.floor((roundedInt % 100_000_000) / 10_000);
    const rem = roundedInt % 10_000;
    const parts = [];
    if (eok > 0) parts.push(`${eok.toLocaleString('en-US')}억`);
    if (man > 0) parts.push(`${man.toLocaleString('en-US')}만`);
    if (rem > 0) parts.push(`${rem.toLocaleString('en-US')}달러`);
    return rem > 0 ? `${sign}${parts.join(' ')}` : `${sign}${parts.join(' ')} 달러`;
  }
  if (abs >= 1000) return `${sign}${roundedInt.toLocaleString('en-US')}달러`;
  if (abs >= 1) return `${sign}${abs.toFixed(2)}달러`;
  return `${sign}${abs.toFixed(4)}달러`;
}

export function fmtPrice(v, kr = false) {
  return kr ? fmtUsdKo(v) : fmtPriceEn(v);
}

function fmtUsd(v, kr) {
  return fmtPrice(v, kr);
}

export function fmtUpbitVolumeKo(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  const rounded = Math.round(n);
  const eok = Math.floor(rounded / 100_000_000);
  const man = Math.floor((rounded % 100_000_000) / 10_000);
  const rem = rounded % 10_000;
  if (eok > 0 && man > 0) return `${eok.toLocaleString('en-US')}억 ${man.toLocaleString('en-US')}만 원`;
  if (eok > 0 && rem > 0) return `${eok.toLocaleString('en-US')}억 ${rem.toLocaleString('en-US')}원`;
  if (eok > 0) return `${eok.toLocaleString('en-US')}억 원`;
  if (man > 0 && rem > 0) return `${man.toLocaleString('en-US')}만 ${rem.toLocaleString('en-US')}원`;
  if (man > 0) return `${man.toLocaleString('en-US')}만 원`;
  return `${rem.toLocaleString('en-US')}원`;
}

export function fmtUpbitVolumeEn(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n >= 1e12) return `KRW ${(n / 1e12).toFixed(1)}T`;
  if (n >= 1e9) return `KRW ${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `KRW ${(n / 1e6).toFixed(1)}M`;
  return `KRW ${Math.round(n).toLocaleString('en-US')}`;
}

export function fmtPct(v) {
  const n = parseFloat(v);
  if (isNaN(n)) return '+0.00%';
  if (n === 0) return '+0.00%';
  return `${n > 0 ? '+' : MINUS}${Math.abs(n).toFixed(2)}%`;
}

function pctState(v) {
  const n = parseFloat(v);
  if (isNaN(n) || n === 0) return 'flat';
  return n > 0 ? 'up' : 'down';
}

export function fmtEtfFlow(flowM, kr) {
  const n = parseFloat(flowM);
  if (isNaN(n)) return '--';
  const sign = n > 0 ? '+' : n < 0 ? MINUS : '';
  const absM = Math.abs(n);
  if (!kr) {
    return n === 0 ? '$0.0M' : `${sign}$${absM.toFixed(1)}M`;
  }
  const manUsd = Math.round(absM * 100); // 1M USD = 100만 달러
  if (manUsd === 0) return '0달러';
  const eok = Math.floor(manUsd / 10000);
  const remMan = manUsd % 10000;
  if (eok > 0 && remMan > 0) {
    return `${sign}${eok.toLocaleString('en-US')}억 ${remMan.toLocaleString('en-US')}만 달러`;
  }
  if (eok > 0) {
    return `${sign}${eok.toLocaleString('en-US')}억 달러`;
  }
  return `${sign}${remMan.toLocaleString('en-US')}만 달러`;
}

// F&G 게이지 바늘 좌표 (레거시 analysis 카드 하위호환 유지)
export function fngNeedle(value) {
  const v = Math.max(0, Math.min(100, parseFloat(value) || 0));
  const ang = (Math.PI / 180) * (180 - v * 1.8);
  return {
    x2: +(75 + 50 * Math.cos(ang)).toFixed(1),
    y2: +(80 - 50 * Math.sin(ang)).toFixed(1),
  };
}

const FNG_LABEL_KO = {
  'extreme fear': '극단적 공포',
  'fear': '공포',
  'neutral': '중립',
  'greed': '탐욕',
  'extreme greed': '극단적 탐욕',
};

const FNG_LABEL_EN = {
  'extreme fear': 'Extreme fear',
  'fear': 'Fear',
  'neutral': 'Neutral',
  'greed': 'Greed',
  'extreme greed': 'Extreme greed',
};

function fngLabelKo(label) {
  return FNG_LABEL_KO[String(label || '').toLowerCase()] || label || '--';
}

function fngLabelEn(label) {
  return FNG_LABEL_EN[String(label || '').toLowerCase()] || label || '--';
}

const MAJOR_NAMES_KO = {
  BTC: '비트코인',
  ETH: '이더리움',
  SOL: '솔라나',
  XRP: '엑스알피',
  SUI: '수이',
};

const MAJOR_NAMES_EN = {
  BTC: 'Bitcoin',
  ETH: 'Ethereum',
  SOL: 'Solana',
  XRP: 'XRP',
  SUI: 'Sui',
};

const WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'];
const WEEKDAY_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function toUtcDate(timestamp) {
  const base = timestamp ? new Date(timestamp) : new Date();
  const ms = isNaN(base.getTime()) ? Date.now() : base.getTime();
  return new Date(ms);
}

function toKstDate(timestamp) {
  return new Date(toUtcDate(timestamp).getTime() + 9 * 60 * 60 * 1000);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function digestDateLabel(lang, session, timestamp) {
  if (lang === 'en') {
    const utc = toUtcDate(timestamp);
    const m = utc.getUTCMonth();
    const d = utc.getUTCDate();
    const w = utc.getUTCDay();
    const hh = pad2(utc.getUTCHours());
    const mm = pad2(utc.getUTCMinutes());
    return `${MONTH_EN[m]} ${d} (${WEEKDAY_EN[w]}) ${hh}:${mm} UTC`;
  }
  const kst = toKstDate(timestamp);
  const m = kst.getUTCMonth();
  const d = kst.getUTCDate();
  const w = kst.getUTCDay();
  const isMorning = session?.type !== 'evening';
  return `${m + 1}월 ${d}일 (${WEEKDAY_KO[w]}) ${isMorning ? '아침' : '저녁'}`;
}

export function digestHeaderTime(lang, timestamp) {
  const kst = toKstDate(timestamp);
  const y = kst.getUTCFullYear();
  const m = kst.getUTCMonth();
  const d = kst.getUTCDate();
  const hh = pad2(kst.getUTCHours());
  const mm = pad2(kst.getUTCMinutes());
  if (lang === 'en') return `${MONTH_EN[m]} ${d}, ${y} · ${hh}:${mm} KST`;
  return `${y}년 ${m + 1}월 ${d}일 · ${hh}:${mm} KST`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function accentHeadlineHtml(headline, accent) {
  const text = String(headline || '');
  const mark = String(accent || '');
  const escaped = escapeHtml(text);
  if (!mark || mark === '--' || mark === '$--' || !text.includes(mark)) return escaped;
  const escapedMark = escapeHtml(mark);
  return escaped.replace(escapedMark, `<span class="accent">${escapedMark}</span>`);
}

function sameObservedMinute(a, b) {
  if (!a || !b) return false;
  const da = new Date(a);
  const db = new Date(b);
  if (isNaN(da.getTime()) || isNaN(db.getTime())) return false;
  return da.getUTCFullYear() === db.getUTCFullYear()
    && da.getUTCMonth() === db.getUTCMonth()
    && da.getUTCDate() === db.getUTCDate()
    && da.getUTCHours() === db.getUTCHours()
    && da.getUTCMinutes() === db.getUTCMinutes();
}

function formatObservedTime(kr, timestamp) {
  if (kr) {
    const kst = toKstDate(timestamp);
    const y = kst.getUTCFullYear();
    const m = kst.getUTCMonth();
    const d = kst.getUTCDate();
    const w = kst.getUTCDay();
    const hh = pad2(kst.getUTCHours());
    const mm = pad2(kst.getUTCMinutes());
    return {
      full: `${y}.${pad2(m + 1)}.${pad2(d)} (${WEEKDAY_KO[w]}) ${hh}:${mm}`,
      short: `${pad2(m + 1)}/${pad2(d)} ${hh}:${mm} KST`,
    };
  }
  const utc = toUtcDate(timestamp);
  const y = utc.getUTCFullYear();
  const m = utc.getUTCMonth();
  const d = utc.getUTCDate();
  const hh = pad2(utc.getUTCHours());
  const mm = pad2(utc.getUTCMinutes());
  return {
    full: `${MONTH_EN[m]} ${d}, ${y} · ${hh}:${mm}`,
    short: `${MONTH_EN[m]} ${d}, ${hh}:${mm} UTC`,
  };
}

function findCoin(data, symbol) {
  if (!data?.market || !Array.isArray(data.market)) return null;
  const upper = String(symbol || '').toUpperCase();
  return data.market.find(c => String(c.symbol || '').toUpperCase() === upper) || null;
}

// 데이터 기반 인사이트 폴백 (외부 호출부 하위호환 유지)
export function buildDataInsight(data, lang) {
  const fg = parseInt(data?.fearGreed?.value ?? 50, 10);
  const btc = findCoin(data, 'BTC');
  const chg = parseFloat(btc?.change24h ?? 0);
  if (lang === 'en') {
    if (fg < 45 && chg > 0) return { text: 'Price climbing while the crowd stays fearful. Extremes rarely last.', author: 'CoinEasy' };
    if (fg > 55 && chg < 0) return { text: 'Greed on the dial, red on the tape. Time to check risk, not chase.', author: 'CoinEasy' };
    return { text: 'Signals over noise. Let the data set the tone for the day.', author: 'CoinEasy' };
  }
  if (fg < 45 && chg > 0) return { text: '공포 구간에서 오르는 시장, 군중과 반대편을 살펴볼 때', author: '코인이지' };
  if (fg > 55 && chg < 0) return { text: '탐욕 구간의 조정은 리스크 점검 신호', author: '코인이지' };
  return { text: '시장은 공포 속에서 기회를 만든다', author: '코인이지' };
}

function buildHeroCopy(data, kr) {
  const btc = findCoin(data, 'BTC');
  const fgVal = parseInt(data?.fearGreed?.value ?? 50, 10);
  const premium = parseFloat(data?.kimchi?.premium ?? 0);
  const hasKimchi = !isNaN(parseFloat(data?.kimchi?.premium));

  if (!btc) {
    return {
      headline: kr ? '글로벌 주요 코인 시황 및 국내 수급 점검' : 'Daily crypto market & Korea flow check',
      subtitle: kr
        ? '주요 5개 코인의 24시간 변동률과 국내외 가격 차이를 한눈에 정리했어요.'
        : 'Tracking 24h moves across top five assets and South Korean spot flows.',
      enSub: '',
    };
  }

  const priceStr = fmtUsd(btc.price, kr);
  const btcChg = parseFloat(btc.change24h ?? 0);

  let headline;
  if (btcChg <= -0.3) {
    if (fgVal <= 24) {
      headline = kr ? `비트코인 ${priceStr}, 극단적 공포 속 하락` : `Bitcoin slips to ${priceStr} in extreme fear`;
    } else if (fgVal <= 44) {
      headline = kr ? `비트코인 ${priceStr}, 공포 심리 속 약세` : `Bitcoin dips to ${priceStr} amid market fear`;
    } else if (fgVal >= 56) {
      headline = kr ? `비트코인 ${priceStr}, 탐욕 구간 속 숨고르기` : `Bitcoin pulls back to ${priceStr} despite greed`;
    } else {
      headline = kr ? `비트코인 ${priceStr}, 24시간 전 대비 하락` : `Bitcoin eases to ${priceStr} over 24 hours`;
    }
  } else if (btcChg >= 0.3) {
    if (fgVal <= 24) {
      headline = kr ? `비트코인 ${priceStr}, 극단적 공포 속 반등` : `Bitcoin rebounds to ${priceStr} in extreme fear`;
    } else if (fgVal <= 44) {
      headline = kr ? `비트코인 ${priceStr}, 경계 심리 속 상승` : `Bitcoin climbs to ${priceStr} despite fear`;
    } else if (fgVal >= 75) {
      headline = kr ? `비트코인 ${priceStr}, 극단적 탐욕 속 강세` : `Bitcoin rallies to ${priceStr} in extreme greed`;
    } else if (fgVal >= 56) {
      headline = kr ? `비트코인 ${priceStr}, 매수 심리 속 상승` : `Bitcoin advances to ${priceStr} as greed builds`;
    } else {
      headline = kr ? `비트코인 ${priceStr}, 24시간 전 대비 상승` : `Bitcoin rises to ${priceStr} over 24 hours`;
    }
  } else {
    headline = kr ? `비트코인 ${priceStr}, 보합권에서 방향 탐색` : `Bitcoin holds near ${priceStr} in tight range`;
  }

  const majors = ['BTC', 'ETH', 'SOL', 'XRP', 'SUI'].map(s => findCoin(data, s)).filter(Boolean);
  const upCount = majors.filter(c => parseFloat(c.change24h) > 0).length;
  const downCount = majors.filter(c => parseFloat(c.change24h) < 0).length;

  let kimchiKo = '국내외 가격 차이는 거의 없어요.';
  let kimchiEn = 'Korea traded in line with global prices.';
  if (hasKimchi && premium > 0.5) {
    kimchiKo = `국내 가격은 해외보다 ${fmtPct(premium)} 높아요.`;
    kimchiEn = `Korea traded at a ${fmtPct(premium)} premium to global prices.`;
  } else if (hasKimchi && premium < -0.5) {
    kimchiKo = `국내 가격은 해외보다 ${Math.abs(premium).toFixed(2)}% 낮아요.`;
    kimchiEn = `Korea traded at a ${Math.abs(premium).toFixed(2)}% discount to global prices.`;
  }

  let subtitle;
  if (majors.length === 5 && downCount === 5) {
    subtitle = kr
      ? `주요 코인 5종이 24시간 동안 나란히 내렸고, ${kimchiKo}`
      : `All five major assets fell over 24h while ${kimchiEn}`;
  } else if (majors.length === 5 && upCount === 5) {
    subtitle = kr
      ? `주요 코인 5종이 24시간 동안 나란히 올랐고, ${kimchiKo}`
      : `All five major assets rose over 24h while ${kimchiEn}`;
  } else {
    subtitle = kr
      ? `주요 코인 5종 중 ${upCount}종 상승·${downCount}종 하락으로 엇갈렸고, ${kimchiKo}`
      : `Major assets traded mixed (${upCount} up, ${downCount} down) while ${kimchiEn}`;
  }

  // enSub was the English one-liner under the Korean subtitle only.
  // lang === 'en' never used it: the English card's summary is `subtitle`.
  // 승민: 영어판이 따로 있으므로 한국어판에서는 이 줄을 넣지 않는다.
  // The digest template does not render this field, so an empty string cannot leave a gap.
  const enSub = '';

  return { headline, subtitle, enSub };
}

export const DIGEST_V2_CHARACTERS = Object.freeze([
  '12_narrative_tv.png',
  '01_nansen_smart_money.png',
  '07_daily_brief.png',
  '08_macro_explainer.png',
]);

export function selectDigestEasyBoy(btc, hasFg, fgNum, session, brandDir) {
  const btcChg = btc ? parseFloat(btc.change24h) : NaN;
  let candidate = '07_daily_brief.png';
  let alt = 'EasyBoy Daily Brief';
  if (!isNaN(btcChg) && btcChg >= 4.0) {
    candidate = '12_narrative_tv.png';
    alt = 'EasyBoy Rally';
  } else if ((!isNaN(btcChg) && btcChg >= 1.8 && (!hasFg || fgNum >= 45)) || (hasFg && fgNum >= 60)) {
    candidate = '12_narrative_tv.png';
    alt = 'EasyBoy Rally';
  } else if (!isNaN(btcChg) && btcChg > 0 && hasFg && fgNum <= 30) {
    candidate = '01_nansen_smart_money.png';
    alt = 'EasyBoy Smart Money';
  } else if (session?.type === 'morning') {
    candidate = '07_daily_brief.png';
    alt = 'EasyBoy Daily Brief';
  } else if (session?.type === 'evening' || (hasFg && fgNum > 30)) {
    candidate = '08_macro_explainer.png';
    alt = 'EasyBoy Macro Explainer';
  }
  if (brandDir && existsSync(path.join(brandDir, 'assets', 'brand', candidate))) {
    return { file: candidate, alt };
  }
  return { file: '07_daily_brief.png', alt: 'EasyBoy Daily Brief' };
}

// ─── digest v3 컨텍스트 빌더 ───────────────────────────
export function buildDigestCtx(data, session, lang, _quote) {
  // KO/EN split: only lang === 'en' is the English card. 'kr' and any other value stay Korean.
  const kr = lang !== 'en';
  const brandDir = resolveBrandDir();
  const btc = findCoin(data, 'BTC');
  const kimchi = data?.kimchi;
  const fg = data?.fearGreed;
  const hasKimchi = !isNaN(parseFloat(kimchi?.premium));
  const premium = hasKimchi ? parseFloat(kimchi.premium) : 0;
  const fgNum = parseInt(fg?.value ?? 50, 10);
  const hasFg = fg?.value != null && !isNaN(fgNum);
  const needle = fngNeedle(hasFg ? fgNum : 50);

  const majorSymbols = ['BTC', 'ETH', 'SOL', 'XRP', 'SUI'];
  const majorRows = majorSymbols.map(sym => {
    const c = findCoin(data, sym);
    const logoFile = resolveBundledCoinLogoFile(sym, c?.name || MAJOR_NAMES_EN[sym], brandDir);
    const logoDataUri = isValidLogoDataUri(c?.logoDataUri) ? c.logoDataUri : null;
    return {
      symbol: sym,
      name: kr ? MAJOR_NAMES_KO[sym] : (c?.name || MAJOR_NAMES_EN[sym]),
      display_name: coinDisplayName(sym, kr ? MAJOR_NAMES_KO[sym] : (c?.name || MAJOR_NAMES_EN[sym])),
      logo_file: logoFile,
      logo_data_uri: logoDataUri,
      monogram: coinMonogram(sym),
      price: c ? fmtUsd(c.price, kr) : (kr ? '--' : '$--'),
      chg: c ? fmtPct(c.change24h) : '--',
      state: c ? pctState(c.change24h) : 'flat',
    };
  });

  const altStats = ['ETH', 'SOL', 'SUI', 'XRP'].map(sym => {
    const c = findCoin(data, sym);
    return {
      label: sym,
      value: c ? fmtUsd(c.price, kr) : (kr ? '--' : '$--'),
      delta: c ? fmtPct(c.change24h) : '',
      state: c ? pctState(c.change24h) : 'flat',
    };
  });

  // 하단 좌측 패널: 미국 현물 ETF 자금 흐름 기본 → 미수신 시 업비트 원화 거래대금 상위 폴백
  const hasEtf = Boolean(data?.etf?.btc || data?.etf?.eth);
  const upbit = data?.upbitVolume;
  const upbitRows = Array.isArray(upbit?.rows) ? upbit.rows : [];
  let leftPanelMode = 'upbit_missing';
  let leftTitle;
  let leftBasis;
  let etfRows = [];
  let leftFoot = '';
  let koreaVolRows = [];
  let upbitMissing = '';
  let upbitOk = false;
  let upbitObs = null;

  if (hasEtf) {
    leftPanelMode = 'etf';
    leftTitle = kr ? '미국 현물 ETF 자금 흐름' : 'US spot ETF net flow';
    leftBasis = kr ? '직전 완료된 미국 거래일 기준' : 'Latest completed US trading day';

    const pairs = [
      { sym: 'BTC', item: data.etf.btc },
      { sym: 'ETH', item: data.etf.eth },
    ];
    etfRows = pairs.map(({ sym, item }) => {
      const flow = parseFloat(item?.totalFlow);
      const valid = !isNaN(flow);
      const desc = !valid
        ? (kr ? '집계 대기' : 'Pending')
        : flow > 0
          ? (kr ? '현물 ETF 순유입' : 'Spot ETF net inflow')
          : flow < 0
            ? (kr ? '현물 ETF 순유출' : 'Spot ETF net outflow')
            : (kr ? '현물 ETF 보합' : 'Spot ETF flat');
      return {
        symbol: sym,
        logo_file: resolveCoinLogoFile(sym, brandDir),
        monogram: coinMonogram(sym),
        desc,
        val: valid ? fmtEtfFlow(flow, kr) : '--',
        state: valid ? pctState(flow) : 'flat',
        flow: valid ? flow : 0,
      };
    });

    const f0 = etfRows[0]?.flow ?? 0;
    const f1 = etfRows[1]?.flow ?? 0;
    if (f0 < 0 && f1 < 0) {
      leftFoot = kr ? '두 자산 모두 순유출 · 원자료 Farside Investors' : 'Both assets saw net outflows · Source: Farside';
    } else if (f0 > 0 && f1 > 0) {
      leftFoot = kr ? '두 자산 모두 순유입 · 원자료 Farside Investors' : 'Both assets saw net inflows · Source: Farside';
    } else {
      leftFoot = kr ? '미국 현물 ETF 일간 순유출입 · 원자료 Farside' : 'US spot ETF daily net flow · Source: Farside';
    }
  } else if (upbit?.ok) {
    koreaVolRows = upbitRows.slice(0, 3).map((c, idx) => {
      const sym = String(c.symbol || '').toUpperCase();
      const name = kr ? (c.korean || '') : (c.english || '');
      const vol = kr ? fmtUpbitVolumeKo(c.volumeKrw) : fmtUpbitVolumeEn(c.volumeKrw);
      if (!sym || !vol) return null;
      const logoFile = resolveBundledCoinLogoFile(sym, c.english || c.korean, brandDir);
      const logoDataUri = isValidLogoDataUri(c.logoDataUri) ? c.logoDataUri : null;
      return {
        rank: String(idx + 1),
        symbol: sym,
        name,
        label: name ? `${sym} · ${name}` : sym,
        logo_file: logoFile,
        logo_data_uri: logoDataUri,
        monogram: coinMonogram(sym),
        vol,
      };
    }).filter(Boolean);
    upbitOk = Boolean(upbit.fetchedAt && koreaVolRows.length > 0);
    if (upbitOk) {
      leftPanelMode = 'upbit';
      leftTitle = kr ? '업비트 원화 거래대금 상위' : 'Upbit KRW trading volume';
      upbitObs = formatObservedTime(kr, upbit.fetchedAt);
      leftBasis = kr ? `24시간 누적 · 조회 ${upbitObs.short}` : `24h cumulative · ${upbitObs.short}`;
      leftFoot = kr ? '업비트 공개 API · 원화 마켓 24시간 누적' : 'Upbit public API · KRW markets, 24h cumulative';
    }
  }

  if (!hasEtf && !upbitOk) {
    const topKorea = (data?.korea?.volumeTop10 || []).slice(0, 3);
    if (topKorea.length > 0) {
      leftPanelMode = 'korea_vol';
      leftTitle = kr ? '국내 원화 거래대금 상위' : 'Korea 24h KRW turnover';
      leftBasis = kr ? '업비트 KRW 마켓 · 24시간 누적' : 'Upbit KRW market · 24h volume';
      koreaVolRows = topKorea.map((c, idx) => {
        const sym = String(c.symbol || '--').toUpperCase();
        const logoFile = resolveBundledCoinLogoFile(sym, c.english || c.korean, brandDir);
        const logoDataUri = isValidLogoDataUri(c.logoDataUri) ? c.logoDataUri : null;
        return {
          rank: String(idx + 1),
          symbol: sym,
          name: kr ? (c.korean || MAJOR_NAMES_KO[sym] || sym) : (MAJOR_NAMES_EN[sym] || sym),
          logo_file: logoFile,
          logo_data_uri: logoDataUri,
          monogram: coinMonogram(sym),
          vol: c.volume || '--',
          sub_period: kr ? '24시간' : '24h vol',
        };
      });
      while (koreaVolRows.length < 3) {
        koreaVolRows.push({
          rank: String(koreaVolRows.length + 1),
          symbol: '--',
          name: '',
          logo_file: null,
          logo_data_uri: null,
          monogram: '--',
          vol: '--',
          sub_period: kr ? '24시간' : '24h vol',
        });
      }
    } else {
      leftPanelMode = 'upbit_missing';
      leftTitle = kr ? '업비트 원화 거래대금 상위' : 'Upbit KRW trading volume';
      leftBasis = kr ? '업비트 공개 API' : 'Upbit public API';
      upbitMissing = kr ? '[확인 필요]' : '[Needs check]';
      leftFoot = kr ? '업비트 공개 API · 원화 마켓 24시간 누적' : 'Upbit public API · KRW markets, 24h cumulative';
    }
  }

  // 하단 우측 패널: 트렌딩 TOP 3 (동일 카드 내 주요 코인 변동률 일치 보장 — B2)
  const trendRows = (data?.trending || []).slice(0, 3).map((t, idx) => {
    const sym = String(t.symbol || '--').toUpperCase();
    const logoFile = resolveBundledCoinLogoFile(sym, t.name, brandDir);
    const matchedMajor = (!t.name || logoFile) ? findCoin(data, sym) : null;
    const unifiedChg = matchedMajor ? matchedMajor.change24h : t.priceChange24h;
    const displaySub = kr
      ? ((matchedMajor && MAJOR_NAMES_KO[sym]) || t.name || '')
      : (t.name || (matchedMajor && MAJOR_NAMES_EN[sym]) || '');
    const logoDataUri = isValidLogoDataUri(t.logoDataUri)
      ? t.logoDataUri
      : (matchedMajor && isValidLogoDataUri(matchedMajor.logoDataUri) ? matchedMajor.logoDataUri : null);
    return {
      rank: String(idx + 1),
      name: sym,
      sub: displaySub,
      logo_file: logoFile,
      logo_data_uri: logoDataUri,
      monogram: coinMonogram(sym),
      chg: fmtPct(unifiedChg),
      state: pctState(unifiedChg),
    };
  });
  while (trendRows.length < 3) {
    trendRows.push({
      rank: String(trendRows.length + 1),
      name: '--',
      sub: '',
      logo_file: null,
      logo_data_uri: null,
      monogram: '--',
      chg: '--',
      state: 'flat',
    });
  }

  let kimchiTag;
  let kimchiStateCls = 'flat';
  if (hasKimchi && premium > 0.5) {
    kimchiTag = kr ? '국내 강세 (김프)' : 'Korea premium';
    kimchiStateCls = 'up';
  } else if (hasKimchi && premium < -0.5) {
    kimchiTag = kr ? '국내 약세 (역프)' : 'Korea discount';
    kimchiStateCls = 'down';
  } else {
    kimchiTag = kr ? '거의 같음' : 'Near parity';
  }

  const fngStateCls = !hasFg ? 'flat' : fgNum <= 44 ? 'down' : fgNum >= 56 ? 'up' : 'flat';
  const fngBarPct = hasFg ? Math.max(4, Math.min(100, fgNum)) : 50;
  const fngMeta = !hasFg
    ? (kr ? '시장 심리 지표 집계 중' : 'Market sentiment index pending')
    : fgNum <= 44
      ? (kr ? '0에 가까울수록 투자 심리가 위축된 구간' : 'Closer to 0 signals deeper market caution')
      : fgNum >= 56
        ? (kr ? '100에 가까울수록 매수 심리가 과열된 구간' : 'Closer to 100 signals heightened optimism')
        : (kr ? '50 전후는 공포·탐욕 어느 쪽도 아닌 중립 구간' : 'Around 50 indicates balanced sentiment');

  const sessionWordKo = session?.type === 'evening' ? '저녁 시황' : '아침 시황';

  const obs = formatObservedTime(kr, data?.timestamp);
  const hero = buildHeroCopy(data, kr);

  const timesDiffer = !hasEtf && upbitOk && !sameObservedMinute(data?.timestamp, upbit.fetchedAt);
  let sourcesKo;
  let sourcesEn;
  if (hasEtf) {
    sourcesKo = `출처 업비트 · 바이낸스 · CoinGecko · CoinMarketCap · Farside · 조회 ${obs.short}`;
    sourcesEn = `Sources: Upbit · Binance · CoinGecko · CoinMarketCap · Farside · ${obs.short}`;
  } else if (leftPanelMode === 'korea_vol') {
    sourcesKo = `출처 업비트 · 바이낸스 · CoinGecko · CoinMarketCap · 조회 ${obs.short}`;
    sourcesEn = `Sources: Upbit · Binance · CoinGecko · CoinMarketCap · ${obs.short}`;
  } else if (upbitOk) {
    sourcesKo = timesDiffer
      ? `출처 업비트 · 바이낸스 · CoinGecko · CoinMarketCap · 본문 조회 ${obs.short} · 업비트 거래대금 조회 ${upbitObs.short}`
      : `출처 업비트 · 바이낸스 · CoinGecko · CoinMarketCap · 조회 ${obs.short}`;
    sourcesEn = timesDiffer
      ? `Sources: Upbit · Binance · CoinGecko · CoinMarketCap · card body ${obs.short} · Upbit volume ${upbitObs.short}`
      : `Sources: Upbit · Binance · CoinGecko · CoinMarketCap · ${obs.short}`;
  } else {
    sourcesKo = `출처 업비트 · 바이낸스 · CoinGecko · CoinMarketCap · 본문 조회 ${obs.short} · 업비트 거래대금 [확인 필요]`;
    sourcesEn = `Sources: Upbit · Binance · CoinGecko · CoinMarketCap · card body ${obs.short} · Upbit volume [Needs check]`;
  }

  const easyboyPose = selectDigestEasyBoy(btc, hasFg, fgNum, session, brandDir);

  return {
    card_type: 'digest',
    lang_attr: kr ? 'ko' : 'en',
    card_w: 1080,
    card_h: 1350,
    easyboy_file: easyboyPose.file,
    easyboy_alt: easyboyPose.alt,
    headline_px: kr ? 44 : 46,
    subtitle_px: 21,
    period_w: kr ? 46 : 30,
    badge_flag: false,
    series: kr ? '데일리 브리핑' : 'DAILY BRIEFING',
    series_pill: kr ? '코인이지 데일리 · 마켓 브리프' : 'COINEASY DAILY · MARKET BRIEF',
    date_label: digestDateLabel(lang, session, data?.timestamp),
    header_time: digestHeaderTime(lang, data?.timestamp),
    headline_html: accentHeadlineHtml(hero.headline, btc ? fmtUsd(btc.price, kr) : ''),
    kimchi_kpi_label: kr ? '김치 프리미엄' : 'Kimchi premium',
    kimchi_kpi_note: kimchi?.krwRate
      ? `${kimchiTag} · FX ₩${kimchi.krwRate}/USDT`
      : kimchiTag,
    fng_kpi_label: kr ? '공포·탐욕' : 'Fear & Greed',
    fng_kpi_value: hasFg ? `${fgNum} / 100` : '--',
    left_kpi_label: leftPanelMode === 'etf'
      ? (kr ? '미국 현물 ETF' : 'US spot ETF flow')
      : (kr ? '원화 24시간 거래대금' : 'KRW 24h volume'),
    trend_kpi_label: kr ? '한국 트렌딩 · 24시간' : 'Trending in Korea · 24h',
    footer_handle: '@Coiniseasy · coineasy.xyz',
    obs_label: kr ? '조회 시각 기준 (KST)' : 'Observed at (UTC)',
    obs_time: obs.full,
    kicker: kr ? `코인이지 데일리 · ${sessionWordKo}` : 'COINEASY DAILY · MARKET BRIEF',
    headline: hero.headline,
    subtitle: hero.subtitle,
    en_sub: hero.enSub,
    hero_value: btc ? fmtUsd(btc.price, kr) : (kr ? '--' : '$--'),
    hero_tag: btc ? fmtPct(btc.change24h) : '+0.00%',
    hero_state: btc ? pctState(btc.change24h) : 'flat',
    stats: altStats,
    majors_title: kr ? '주요 코인 시세' : 'Major assets',
    majors_basis: kr ? '시가총액 상위 주요 5종 · 24시간 전 대비' : 'Top 5 tracked majors · vs 24h ago',
    period_tag: kr ? '24시간' : '24h',
    major_rows: majorRows,
    kimchi_label: kr ? '김치 프리미엄 · 국내외 가격 차이' : 'Kimchi premium · KRW vs global',
    kimchi_value: hasKimchi ? fmtPct(premium) : '--',
    kimchi_tag: kimchiTag,
    kimchi_state_cls: kimchiStateCls,
    kimchi_sub: kimchi?.krwRate
      ? (kr ? `업비트·바이낸스 BTC · 환율 ${kimchi.krwRate}원/USDT` : `Upbit vs Binance BTC · FX ₩${kimchi.krwRate}/USDT`)
      : (kr ? '업비트 원화가와 바이낸스 달러가 비교' : 'Upbit KRW vs Binance USDT spot'),
    fng_title: kr ? '공포·탐욕 지수 · 0~100' : 'Fear & Greed · 0–100 scale',
    fng_value: hasFg ? String(fgNum) : '--',
    fng_label: hasFg ? (kr ? fngLabelKo(fg?.label) : fngLabelEn(fg?.label)) : '--',
    fng_state_cls: fngStateCls,
    fng_bar_pct: fngBarPct,
    fng_meta: fngMeta,
    fng_x2: needle.x2,
    fng_y2: needle.y2,
    left_panel_mode: leftPanelMode,
    left_title: leftTitle,
    left_basis: leftBasis,
    etf_rows: etfRows,
    upbit_missing: upbitMissing,
    times_differ: timesDiffer,
    left_foot: leftFoot,
    korea_vol_rows: koreaVolRows,
    trend_label: kr ? '한국 트렌딩 상위 3종' : 'Trending in Korea',
    trend_basis: kr ? '실시간 검색 상위 · 24시간 변동' : 'Most searched · 24h change',
    trend_rows: trendRows,
    note_label: kr ? '참고' : 'Note',
    note_body: kr
      ? '김치 프리미엄은 국내 원화 가격이 해외 달러 환산 가격보다 비싼 정도예요 (±0.5% 안쪽은 중립).'
      : 'Kimchi premium compares South Korean KRW prices with global USD prices (within ±0.5% is neutral).',
    src_line: kr ? sourcesKo : sourcesEn,
    nfa_line: kr ? '투자 조언 아님' : 'Not financial advice',
  };
}

// ─── 템플릿 렌더 → PNG ────────────────────────────────
async function fitDigestLayout(page) {
  await page.evaluate(() => {
    const shrink = (el, minPx) => {
      if (!el) return;
      let size = parseFloat(getComputedStyle(el).fontSize);
      const overflowed = () => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
      while (overflowed() && size > minPx) {
        size -= 1;
        el.style.fontSize = `${size}px`;
      }
    };
    const lineCount = (el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length;
    };
    const lastLineWords = (el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = [...range.getClientRects()];
      if (rects.length < 2) return 2;
      const lastTop = rects[rects.length - 1].top;
      return rects.filter((rect) => Math.abs(rect.top - lastTop) < 2).length;
    };
    const balance = (el) => {
      if (!el) return;
      const words = el.textContent.trim().split(/\s+/);
      if (words.length < 3 || lineCount(el) < 2 || lastLineWords(el) > 1) return;
      const html = el.innerHTML;
      const lastSpace = html.lastIndexOf(' ');
      if (lastSpace < 0) return;
      const prevSpace = html.lastIndexOf(' ', lastSpace - 1);
      if (prevSpace < 0) return;
      el.innerHTML = `${html.slice(0, prevSpace)}<br>${html.slice(prevSpace + 1)}`;
    };
    shrink(document.querySelector('.headline'), 30);
    shrink(document.querySelector('.subtitle'), 16);
    balance(document.querySelector('.headline'));
    balance(document.querySelector('.subtitle'));
    document.querySelectorAll('.m-name, .m-price, .mm .val').forEach((el) => shrink(el, 13));
  });
}

export async function renderKoreaCard(ctx, templateName = 'korea_card.html.j2') {
  const brandDir = resolveBrandDir();
  if (!brandDir) throw new Error('coineasy_brand 디렉토리를 찾을 수 없음 (COINEASY_BRAND_DIR 확인)');

  const launchCfg = await resolveLaunch();
  if (!launchCfg) throw new Error('chromium 실행 파일을 찾을 수 없음 (@sparticuz/chromium 또는 COINEASY_CHROMIUM_PATH 확인)');

  const tplPath = path.join(brandDir, 'templates', templateName);
  const tpl = await readFile(tplPath, 'utf8');
  const env = new nunjucks.Environment(null, { autoescape: true });
  const html = env.renderString(tpl, {
    assets: pathToFileURL(path.join(brandDir, 'assets')).href,
    ...ctx,
  });

  // file:// 서브리소스(폰트/이미지) 로딩을 위해 임시 파일로 저장 후 goto
  const tmpDir = await (async () => {
    const d = path.join(os.tmpdir(), `coineasy-card-${process.pid}-${Date.now()}`);
    await mkdir(d, { recursive: true });
    return d;
  })();
  const tmpHtml = path.join(tmpDir, 'card.html');
  await writeFile(tmpHtml, html, 'utf8');

  const { default: puppeteer } = await import('puppeteer-core');
  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath: launchCfg.executablePath,
      headless: launchCfg.headless,
      dumpio: true,
      args: launchCfg.args,
    });
  } catch (err) {
    console.error(`[brand-card] chromium 기동 실패 (source=${launchCfg.source}, executablePath=${launchCfg.executablePath}): ${err.message}`);
    console.error(err.stack);
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
  try {
    const page = await browser.newPage();
    await page.setViewport({
      width: ctx.card_w || 1600,
      height: ctx.card_h || 900,
      deviceScaleFactor: 1,
    });
    await page.goto(pathToFileURL(tmpHtml).href, { waitUntil: 'networkidle0', timeout: 30000 });
    await page.evaluateHandle('document.fonts.ready');
    if (templateName === 'digest_v2.html.j2') await fitDigestLayout(page);
    const buf = await page.screenshot({ type: 'png' });
    return Buffer.from(buf);
  } finally {
    await browser.close().catch(() => {});
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

// ─── 다이제스트 카드 (KR/EN, 1080×1350 v3) ────────────
export async function renderDigestCard(data, session, lang = 'kr') {
  if (!session) {
    const kstHour = (new Date().getUTCHours() + 9) % 24;
    session = kstHour < 12 ? { type: 'morning' } : { type: 'evening' };
  }
  await hydrateOfficialCoinLogos(data, { brandDir: resolveBrandDir() });
  const ctx = buildDigestCtx(data, session, lang, null);
  return renderKoreaCard(ctx, 'digest_v2.html.j2');
}
