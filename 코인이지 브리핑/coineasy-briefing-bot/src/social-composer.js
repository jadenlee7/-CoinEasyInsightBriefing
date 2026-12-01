// src/social-composer.js
// =======================
// Typefully(X/LinkedIn/Threads) 기본 본문용 영어 카피 컴포저 및 $TICKER 캐시태그 유틸리티.
// 기본 본문 정책: 전부 영어, 해시태그(#)/외부 링크/팔로우 CTA 금지, em dash 금지.
// 모든 코인 티커는 $TICKER 캐시태그로 표기해 X·소셜 검색 및 알고리즘 확산력을 높인다.
// 승인된 Telegram 링크는 typefully-poster.js가 X의 마지막 답글에만 붙인다.
// X 네이티브 리듬 (한 줄 한 생각, 줄 사이 빈 줄, 한 줄 60자 이내, 전체 272자 이내).

const MONTH_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const MAX_LINE_LEN = 60;
export const MAX_TOTAL_LEN = 272;

const RESERVED_NON_TICKERS = new Set([
  'USD', 'KRW', 'JPY', 'EUR', 'GBP', 'CNY',
  'ETF', 'ETN', 'TVL', 'DEX', 'CEX', 'NFT', 'RWA', 'DEFI',
  'KST', 'UTC', 'EST', 'EDT', 'PST',
  'SEC', 'FED', 'FOMC', 'CPI', 'PPI', 'GDP', 'API', 'CEO',
]);

// 100% 공식 검증된 X 계정 매핑 (미검증·동명이인 티커는 절대 추측하지 않음)
export const VERIFIED_ASSET_HANDLES = Object.freeze({
  ETH: 'ethereum',
  SOL: 'solana',
  XRP: 'Ripple',
  SUI: 'SuiNetwork',
  USDT: 'Tether_to',
  USDC: 'circle',
  EUL: 'eulerfinance',
  PENGU: 'pudgypenguins',
  LINK: 'chainlink',
  UNI: 'Uniswap',
  AAVE: 'aave',
  ARB: 'arbitrum',
  OP: 'Optimism',
  APT: 'Aptos',
  ONDO: 'OndoFinance',
  HYPE: 'HyperliquidX',
  BERA: 'berachain',
  KAIA: 'KaiaChain',
  WEMIX: 'WemixNetwork',
  MBX: 'MARBLEXofficial',
  NXPC: 'MaplestoryU',
  IBIT: 'BlackRock',
});

/**
 * 오늘 브리핑에 등장한 거래소·상위 거래대금·트렌딩 프로젝트의 검증된 공식 @계정 요약 줄 생성.
 * 루트 포스트(Post 1) 무멘션·무링크 리듬은 그대로 유지하고 X 스레드 답글에 부착한다.
 */
export function composeVerifiedMentionsLine(data, maxHandles = 5) {
  if (!data || typeof data !== 'object') return null;
  const handles = [];
  const seen = new Set();
  const add = (handle) => {
    if (!handle) return;
    const low = handle.toLowerCase();
    if (seen.has(low) || handles.length >= maxHandles) return;
    seen.add(low);
    handles.push(`@${handle}`);
  };

  if (data?.upbitVolume?.ok && Array.isArray(data.upbitVolume.rows) && data.upbitVolume.rows.length > 0) {
    add('Official_Upbit');
    for (const r of data.upbitVolume.rows.slice(0, 3)) {
      const sym = String(r?.symbol || '').trim().toUpperCase();
      add(VERIFIED_ASSET_HANDLES[sym]);
    }
  }
  for (const t of (data?.trending || []).slice(0, 3)) {
    const sym = String(t?.symbol || '').trim().toUpperCase();
    add(VERIFIED_ASSET_HANDLES[sym]);
  }
  if (handles.length < 3) {
    for (const m of (data?.market || []).slice(0, 5)) {
      const sym = String(m?.symbol || '').trim().toUpperCase();
      add(VERIFIED_ASSET_HANDLES[sym]);
    }
  }
  if (handles.length === 0) return null;
  return `Ecosystems in focus: ${handles.join(' ')}`;
}

/**
 * 영어 요약 본문(socialText) 내 $TICKER 및 거래소 키워드에서 검증된 공식 @계정 줄 추출.
 */
export function composeVerifiedMentionsFromText(text, maxHandles = 5) {
  if (!text || typeof text !== 'string') return null;
  const handles = [];
  const seen = new Set();
  const add = (handle) => {
    if (!handle) return;
    const low = handle.toLowerCase();
    if (seen.has(low) || handles.length >= maxHandles) return;
    seen.add(low);
    handles.push(`@${handle}`);
  };
  if (/\bUpbit\b/i.test(text)) add('Official_Upbit');
  const matches = text.matchAll(/\$([A-Za-z][A-Za-z0-9._+-]{1,14})\b/g);
  for (const m of matches) {
    const sym = String(m[1] || '').toUpperCase();
    add(VERIFIED_ASSET_HANDLES[sym]);
  }
  if (handles.length === 0) return null;
  return `Ecosystems in focus: ${handles.join(' ')}`;
}

export function formatCashtag(symbol) {
  const raw = String(symbol || '').trim().replace(/^\$+/, '');
  if (!raw || raw === '--' || raw.toUpperCase() === 'N/A') return null;
  const clean = raw.replace(/[^A-Za-z0-9._+-]/g, '');
  if (!clean || !/^[A-Za-z0-9]/.test(clean)) return null;
  const normalized = /[a-z]/.test(clean) && /[A-Z]/.test(clean) ? clean : clean.toUpperCase();
  return `$${normalized}`;
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 본문 내 알려진 코인 심볼 앞에 $가 빠져 있으면 $TICKER로 보정한다.
 * URL, 해시태그(#), 멘션(@), 이미 $가 붙은 티커는 건드리지 않는다.
 */
export function applyInlineCashtags(text, symbols = []) {
  if (!text || typeof text !== 'string') return text;
  const unique = [];
  const seen = new Set();
  for (const sym of symbols) {
    const clean = String(sym || '').trim().replace(/^\$+/, '');
    const upper = clean.toUpperCase();
    if (!clean || upper.length < 2 || RESERVED_NON_TICKERS.has(upper) || seen.has(upper)) continue;
    if (!/^[A-Za-z][A-Za-z0-9._+-]{1,14}$/.test(clean)) continue;
    seen.add(upper);
    unique.push(clean);
  }
  unique.sort((a, b) => b.length - a.length);

  return text
    .split('\n')
    .map(line => {
      // URL이 포함된 줄은 링크 훼손 방지를 위해 스킵
      if (/https?:\/\/|t\.me\//i.test(line)) return line;
      let updated = line;
      for (const sym of unique) {
        const tag = formatCashtag(sym);
        if (!tag) continue;
        const re = new RegExp(`(?<![A-Za-z0-9$#@/_-])${escapeRegex(sym)}(?![A-Za-z0-9])`, 'g');
        updated = updated.replace(re, tag);
      }
      return updated;
    })
    .join('\n');
}

function findCoin(data, symbol) {
  if (!data?.market || !Array.isArray(data.market)) return null;
  const target = String(symbol || '').toUpperCase();
  return data.market.find(c => String(c.symbol || '').toUpperCase() === target) || null;
}

function fmtUsd(v) {
  const n = parseFloat(v);
  if (isNaN(n)) return null;
  if (n >= 1000) return `$${Math.round(n).toLocaleString('en-US')}`;
  return `$${n.toFixed(2)}`;
}

function buildCashtagListLine(prefix, rawSymbols, maxCount = 3) {
  const tags = [];
  const seen = new Set();
  for (const sym of rawSymbols) {
    const tag = formatCashtag(sym);
    if (!tag || seen.has(tag.toUpperCase())) continue;
    seen.add(tag.toUpperCase());
    tags.push(tag);
    if (tags.length >= maxCount) break;
  }
  for (let n = tags.length; n >= 1; n--) {
    const candidate = `${prefix}: ${tags.slice(0, n).join(', ')}.`;
    if (candidate.length <= MAX_LINE_LEN) return candidate;
  }
  return null;
}

export function composeEnglishDigest(data, session) {
  const kst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const dateEn = `${MONTH_EN[kst.getUTCMonth()]} ${kst.getUTCDate()}`;
  const sessionWord = session?.type === 'evening' ? 'evening' : 'morning';

  // dropOrder가 클수록 전체 272자 초과 시 먼저 제거 (0은 필수 유지, $TICKER 라인은 최대한 보존)
  const lines = [];
  const push = (text, dropOrder = 0) => {
    if (text) lines.push({ text, dropOrder });
  };

  push(`Korea ${sessionWord} check, ${dateEn}.`);

  const btc = findCoin(data, 'BTC');
  if (btc) {
    const chg = parseFloat(btc.change24h);
    const dir = isNaN(chg) ? null : chg >= 0 ? 'up' : 'down';
    const price = fmtUsd(btc.price);
    if (price && dir) {
      push(`${formatCashtag('BTC')} ${price}, ${dir} ${Math.abs(chg).toFixed(1)}% in 24h.`);
    }
  }

  const premium = parseFloat(data?.kimchi?.premium);
  if (!isNaN(premium)) {
    push(`Kimchi premium at ${premium >= 0 ? '+' : ''}${premium.toFixed(1)}%.`);
    if (premium < -0.5) {
      push('Korea still trades below global.', 3);
    } else if (premium > 2) {
      push('Local demand is running hot.', 3);
    }
  }

  const fg = data?.fearGreed;
  if (fg?.value != null) {
    const label = String(fg.label || '').toLowerCase() || 'neutral';
    push(`Fear and Greed at ${fg.value}, ${label} zone.`);
  }

  if (data?.upbitVolume?.ok && Array.isArray(data.upbitVolume.rows) && data.upbitVolume.rows.length > 0) {
    const upbitSyms = data.upbitVolume.rows.slice(0, 3).map(r => r.symbol);
    const upbitLine = buildCashtagListLine('Upbit KRW volume', upbitSyms, 3);
    push(upbitLine, 2);
  }

  const trendingSyms = (data?.trending || []).slice(0, 3).map(t => t.symbol).filter(Boolean);
  if (trendingSyms.length) {
    const trendingLine = buildCashtagListLine('Trending in Korea', trendingSyms, 3);
    push(trendingLine, 1);
  }

  push('Daily Korea signal by CoinEasy.');

  // 한 줄 60자 초과분은 버린다 (자르면 문장이 깨지므로)
  let kept = lines.filter(l => l.text.length <= MAX_LINE_LEN);

  // 전체 272자 이내가 될 때까지 dropOrder가 가장 큰 optional 라인부터 제거
  const assemble = () => kept.map(l => l.text).join('\n\n');
  let text = assemble();
  while (text.length > MAX_TOTAL_LEN && kept.some(l => l.dropOrder > 0)) {
    let removeIdx = -1;
    let highestDropOrder = 0;
    for (let i = 0; i < kept.length; i++) {
      if (kept[i].dropOrder >= highestDropOrder && kept[i].dropOrder > 0) {
        highestDropOrder = kept[i].dropOrder;
        removeIdx = i;
      }
    }
    if (removeIdx === -1) break;
    kept = kept.filter((_, i) => i !== removeIdx);
    text = assemble();
  }
  return text;
}
