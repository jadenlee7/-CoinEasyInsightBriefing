// Upbit KRW 24h trading-volume ranking.
// Public API only: GET /v1/market/all, then GET /v1/ticker?markets=KRW-…
// Ranked by acc_trade_price_24h. A partial ticker response is a failure
// so the card never publishes a top-3 built from an incomplete book.

import { resolveUpbitLogoUrl } from './coin-logos.js';

const UPBIT_BASE = 'https://api.upbit.com/v1';
const DEFAULT_CHUNK = 100;

async function defaultFetchJson(url) {
  const once = async () => {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  };
  try {
    return await once();
  } catch (err) {
    if (err.status === 429) {
      await new Promise(r => setTimeout(r, 5000));
      try {
        return await once();
      } catch (retryErr) {
        console.error(`[Upbit volume] ${url}: ${retryErr.message}`);
        return null;
      }
    }
    console.error(`[Upbit volume] ${url}: ${err.message}`);
    return null;
  }
}

export function rankUpbitKrwByTradePrice(markets, tickers) {
  if (!Array.isArray(markets) || !Array.isArray(tickers)) return [];
  const krwMarkets = markets.filter(m => typeof m?.market === 'string' && m.market.startsWith('KRW-'));
  const byMarket = new Map(krwMarkets.map(m => [m.market, m]));
  const seen = new Set();
  const rows = [];
  for (const t of tickers) {
    if (!t || typeof t.market !== 'string' || !byMarket.has(t.market) || seen.has(t.market)) continue;
    const volumeKrw = Number(t.acc_trade_price_24h);
    if (!Number.isFinite(volumeKrw) || volumeKrw < 0) continue;
    seen.add(t.market);
    const meta = byMarket.get(t.market);
    const symbol = t.market.slice(4);
    rows.push({
      market: t.market,
      symbol,
      korean: meta.korean_name || '',
      english: meta.english_name || '',
      volumeKrw,
      logoUrl: resolveUpbitLogoUrl(symbol),
    });
  }
  rows.sort((a, b) => b.volumeKrw - a.volumeKrw || a.symbol.localeCompare(b.symbol));
  return rows;
}

export async function fetchUpbitKrwVolumeTop(options = {}) {
  const fetchJson = options.fetchJson || defaultFetchJson;
  const now = options.now || (() => new Date());
  const base = options.base || UPBIT_BASE;
  const chunkSize = options.chunkSize || DEFAULT_CHUNK;
  const fail = () => ({ ok: false, fetchedAt: now().toISOString(), rows: [] });

  const markets = await fetchJson(`${base}/market/all`);
  if (!Array.isArray(markets)) return fail();
  const krw = markets.filter(m => typeof m?.market === 'string' && m.market.startsWith('KRW-'));
  if (krw.length === 0) return fail();

  const tickers = [];
  for (let i = 0; i < krw.length; i += chunkSize) {
    const q = krw.slice(i, i + chunkSize).map(m => m.market).join(',');
    const part = await fetchJson(`${base}/ticker?markets=${q}`);
    if (!Array.isArray(part)) return fail();
    tickers.push(...part);
  }

  const ranked = rankUpbitKrwByTradePrice(krw, tickers);
  if (ranked.length !== krw.length) return fail();
  return {
    ok: true,
    fetchedAt: now().toISOString(),
    rows: ranked.slice(0, 3),
  };
}
