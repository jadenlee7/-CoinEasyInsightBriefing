// 브랜드 v3 카드/캡션 정책 테스트 (node --test)
// 렌더(chromium) 없이 검증 가능한 항목: footer 규약, EN 컴포저 규칙, v3 digest ctx 매핑, 템플릿 렌더 문자열, 레거시 하위호환.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'fs/promises';
import path from 'path';
import nunjucks from 'nunjucks';

// generator.js는 모듈 로드 시 Anthropic 클라이언트를 만들므로 더미 키 주입
process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || 'test-dummy-key';

const { BRIEFING_FOOTER_HTML, buildFallbackTelegramBriefing } = await import('./generator.js');
const {
  composeEnglishDigest,
  formatCashtag,
  applyInlineCashtags,
  MAX_LINE_LEN,
  MAX_TOTAL_LEN,
} = await import('./social-composer.js');
const { buildDigestCtx, buildKimchiCtx, fngNeedle, fmtEtfFlow, fmtPct, fmtPrice, fmtUsdKo, fmtKrwKo, fmtUpbitVolumeKo, fmtUpbitVolumeEn, resolveBrandDir } = await import('./brand-card.js');
const { fetchUpbitKrwVolumeTop } = await import('./upbit-volume.js');
const { hydrateOfficialCoinLogos, resolveBundledCoinLogoFile } = await import('./coin-logos.js');

const EM_DASH = '—';
const MINUS = '−';

const fixture = {
  timestamp: '2026-11-28T09:00:00.000Z', // 2026-11-28 18:00 KST
  market: [
    { symbol: 'BTC', name: 'Bitcoin', price: 59521, change24h: '-3.48' },
    { symbol: 'ETH', name: 'Ethereum', price: 1651, change24h: '-4.53' },
    { symbol: 'SOL', name: 'Solana', price: 70.96, change24h: '-3.18' },
    { symbol: 'XRP', name: 'XRP', price: 0.9392, change24h: '-3.75' },
    { symbol: 'SUI', name: 'Sui', price: 0.6679, change24h: '-2.79' },
  ],
  fearGreed: { value: '9', label: 'Extreme Fear' },
  kimchi: { premium: '0.02', krwRate: '1,357' },
  etf: {
    btc: { totalFlow: -389.0, flowDirection: '순유출' },
    eth: { totalFlow: -69.4, flowDirection: '순유출' },
  },
  trending: [
    { symbol: 'WLFI', name: 'World Liberty Financial', priceChange24h: '-51.74' },
    { symbol: 'USD1', name: 'USD1', priceChange24h: '-0.41' },
    { symbol: 'BTC', name: 'Bitcoin', priceChange24h: '-3.55' }, // Majors의 -3.48과 달라도 -3.48로 통일되어야 함
  ],
};
const session = { type: 'evening' };

// ─── TG footer 규약 ───────────────────────────────────
test('TG footer: 해시태그 정확히 3개', () => {
  const hashtags = BRIEFING_FOOTER_HTML.match(/#[^\s#<]+/g) || [];
  assert.equal(hashtags.length, 3);
});

test('TG footer: CTA 하이퍼링크 3종 (공지방/소통방/X)', () => {
  assert.match(BRIEFING_FOOTER_HTML, /<a href="https:\/\/t\.me\/coiniseasy">공지방<\/a>/);
  assert.match(BRIEFING_FOOTER_HTML, /<a href="https:\/\/t\.me\/coineasy_official">소통방<\/a>/);
  assert.match(BRIEFING_FOOTER_HTML, /<a href="https:\/\/x\.com\/coiniseasy">X<\/a>/);
  assert.equal((BRIEFING_FOOTER_HTML.match(/<a href=/g) || []).length, 3);
});

test('TG footer: em dash 및 금지 슬로건 없음', () => {
  assert.ok(!BRIEFING_FOOTER_HTML.includes(EM_DASH));
  assert.ok(!/GTM Agency/i.test(BRIEFING_FOOTER_HTML));
});

// ─── Typefully EN 컴포저 규칙 ─────────────────────────
test('EN 컴포저: 해시태그/링크/팔로우 CTA/em dash 금지', () => {
  const text = composeEnglishDigest(fixture, session);
  assert.ok(!text.includes('#'), 'no hashtags');
  assert.ok(!/https?:\/\//.test(text), 'no links');
  assert.ok(!/t\.me|@\w/.test(text), 'no handles/telegram links');
  assert.ok(!/follow/i.test(text), 'no follow CTA');
  assert.ok(!text.includes(EM_DASH), 'no em dash');
});

test('EN 컴포저: X 네이티브 리듬 (빈 줄 간격, 줄당 60자 이내, 전체 272자 이내)', () => {
  const text = composeEnglishDigest(fixture, session);
  const lines = text.split('\n\n');
  assert.ok(lines.length >= 3);
  for (const line of lines) {
    assert.ok(!line.includes('\n'), `single-thought line: ${line}`);
    assert.ok(line.length <= MAX_LINE_LEN, `line too long (${line.length}): ${line}`);
  }
  assert.ok(text.length <= MAX_TOTAL_LEN, `total too long: ${text.length}`);
});

test('EN 컴포저: 전부 영어 (한글 없음) + $TICKER 캐시태그 및 핵심 데이터 포함', () => {
  const text = composeEnglishDigest({ ...fixture, upbitVolume }, session);
  assert.ok(!/[가-힣]/.test(text), 'no Korean characters');
  assert.match(text, /\$BTC \$59,521/);
  assert.match(text, /Kimchi premium/);
  assert.match(text, /Fear and Greed at 9/);
  assert.match(text, /Upbit KRW volume: \$EUL, \$USDT, \$BTC\./);
  assert.match(text, /Trending in Korea: \$WLFI, \$USD1, \$BTC\./);
});

test('캐시태그 유틸리티 및 TG fallback: 모든 티커에 $ 부착, URL·해시태그 보존', () => {
  assert.equal(formatCashtag('btc'), '$BTC');
  assert.equal(formatCashtag('$EVAA'), '$EVAA');
  assert.equal(formatCashtag('NVDAx'), '$NVDAx');
  assert.equal(formatCashtag('--'), null);

  const sample = 'BTC 반등 속 EVAA, XTEN 주목 #비트코인\nhttps://x.com/coiniseasy';
  const annotated = applyInlineCashtags(sample, ['BTC', 'EVAA', 'XTEN']);
  assert.equal(annotated, '$BTC 반등 속 $EVAA, $XTEN 주목 #비트코인\nhttps://x.com/coiniseasy');

  const tgFallback = buildFallbackTelegramBriefing(fixture);
  assert.match(tgFallback, /\$BTC \$59,521/);
  assert.match(tgFallback, /\$ETH \$1,651/);
  assert.match(tgFallback, /\$WLFI -51\.74%/);
});

test('EN 컴포저: 데이터 없어도 안전', () => {
  const text = composeEnglishDigest({}, { type: 'evening' });
  assert.ok(text.length > 0);
  assert.match(text, /Korea evening check/);
});

// ─── 숫자 포맷 (진짜 마이너스 − 및 억·만 달러 표기) ────
test('숫자 포맷: 음수는 U+2212 마이너스(−), 한국어 가격은 형식 B', () => {
  assert.equal(fmtPct('-3.48'), `${MINUS}3.48%`);
  assert.equal(fmtPct('2.14'), '+2.14%');
  assert.equal(fmtEtfFlow(-389.0, true), `${MINUS}3억 8,900만 달러`);
  assert.equal(fmtEtfFlow(-69.4, true), `${MINUS}6,940만 달러`);
  assert.equal(fmtEtfFlow(100.0, true), '+1억 달러');
  assert.equal(fmtEtfFlow(-389.0, false), `${MINUS}$389.0M`);
  assert.equal(fmtUsdKo(59521), '5만 9,521달러');
  assert.equal(fmtUsdKo(1651), '1,651달러');
  assert.equal(fmtUsdKo(70.96), '70.96달러');
  assert.equal(fmtUsdKo(0.9392), '0.9392달러');
  assert.equal(fmtUsdKo(0.6679), '0.6679달러');
  assert.equal(fmtUsdKo(10000), '1만 달러');
  assert.equal(fmtUpbitVolumeKo(169391470000), '1,693억 9,147만 원');
  assert.equal(fmtUpbitVolumeEn(169391470000), 'KRW 169.4B');
  assert.equal(fmtUpbitVolumeKo(NaN), null);
});

// ─── digest v3 ctx 매핑 ──────────────────────────────
const upbitVolume = {
  ok: true,
  fetchedAt: '2026-11-30T14:51:00.000Z', // 2026-11-30 23:51 KST
  rows: [
    { symbol: 'EUL', korean: '오일러', english: 'Euler', volumeKrw: 169391470000 },
    { symbol: 'USDT', korean: '테더', english: 'Tether', volumeKrw: 92531500000 },
    { symbol: 'BTC', korean: '비트코인', english: 'Bitcoin', volumeKrw: 85559120000 },
  ],
};

test('digest v3 ctx: KR 매핑 (형식 B · KST 시각 · 업비트 기본 · BTC 변동률 일치)', () => {
  const ctx = buildDigestCtx(fixture, session, 'kr', null);
  assert.equal(ctx.card_type, 'digest');
  assert.equal(ctx.card_w, 1080);
  assert.equal(ctx.card_h, 1350);
  assert.equal(ctx.obs_label, '조회 시각 기준 (KST)');
  assert.equal(ctx.obs_time, '2026.11.28 (토) 18:00');
  assert.equal(ctx.kicker, '코인이지 데일리 · 저녁 시황');
  assert.match(ctx.src_line, /본문 조회 11\/28 18:00 KST/);
  assert.match(ctx.src_line, /ETF 기준 \[확인 필요\]/);
  assert.equal(ctx.headline, '비트코인 5만 9,521달러, 극단적 공포 속 하락');
  assert.equal(ctx.major_rows[0].price, '5만 9,521달러');
  assert.equal(ctx.major_rows[1].price, '1,651달러');
  assert.equal(ctx.major_rows[2].price, '70.96달러');
  assert.equal(ctx.major_rows[3].price, '0.9392달러');
  assert.equal(ctx.major_rows[4].price, '0.6679달러');
  assert.equal(ctx.kimchi_tag, '거의 같음');
  assert.equal(ctx.kimchi_state_cls, 'flat');
  assert.equal(ctx.fng_label, '극단적 공포');
  assert.equal(ctx.left_panel_mode, 'etf');
  assert.equal(ctx.left_title, '미국 현물 ETF 자금 흐름');
  assert.equal(ctx.left_basis, '직전 완료된 미국 거래일 기준');
  assert.equal(ctx.upbit_missing, '');
  assert.equal(ctx.korea_vol_rows.length, 0);
  assert.equal(ctx.etf_rows[0].logo_file, 'btc.png');
  assert.equal(ctx.etf_rows[0].val, `${MINUS}3억 8,900만 달러`);
  assert.equal(ctx.etf_rows[1].logo_file, 'eth.png');
  assert.equal(ctx.etf_rows[1].val, `${MINUS}6,940만 달러`);
  const btcMajor = ctx.major_rows.find(r => r.symbol === 'BTC');
  const btcTrend = ctx.trend_rows.find(r => r.name === 'BTC');
  assert.equal(btcMajor.chg, `${MINUS}3.48%`);
  assert.equal(btcTrend.chg, `${MINUS}3.48%`);
  assert.equal(ctx.nfa_line, '투자 조언 아님');
});

test('digest v3 ctx: EN 매핑 (한글 없음 · 달러 표기 유지 · 전체 시각 UTC 통일)', () => {
  const ctx = buildDigestCtx(fixture, session, 'en', null);
  assert.equal(ctx.card_w, 1080);
  assert.equal(ctx.card_h, 1350);
  assert.equal(ctx.obs_label, 'Observed at (UTC)');
  assert.equal(ctx.obs_time, 'Nov 28, 2026 · 09:00');
  assert.equal(ctx.date_label, 'Nov 28 (Sat) 09:00 UTC');
  assert.equal(ctx.kicker, 'COINEASY DAILY · MARKET BRIEF');
  assert.match(ctx.src_line, /card body Nov 28, 09:00 UTC/);
  assert.match(ctx.src_line, /ETF as of \[확인 필요\]/);
  assert.ok(!JSON.stringify(ctx).includes('KST'), 'EN ctx must not leak KST');
  assert.equal(ctx.headline, 'Bitcoin slips to $59,521 in extreme fear');
  assert.equal(ctx.major_rows[0].price, '$59,521');
  assert.equal(ctx.kimchi_tag, 'Near parity');
  assert.equal(ctx.fng_label, 'Extreme fear');
  assert.equal(ctx.left_panel_mode, 'etf');
  assert.equal(ctx.left_title, 'US spot ETF net flow');
  assert.equal(ctx.upbit_missing, '');
  assert.equal(ctx.etf_rows[0].val, `${MINUS}$389.0M`);
  assert.equal(ctx.etf_rows[0].logo_file, 'btc.png');
  assert.equal(ctx.nfa_line, 'Not financial advice');
  assert.ok(!/[가-힣]/.test(JSON.stringify(ctx).replaceAll('[확인 필요]', '')), 'EN ctx has no Korean outside the literal check marker');

  // KST 08:00 아침 슬롯(= 전날 23:00 UTC) 날짜 경계 검증
  const morningKstFixture = { ...fixture, timestamp: '2026-12-01T23:00:00.000Z' };
  const amEn = buildDigestCtx(morningKstFixture, { type: 'morning' }, 'en', null);
  const amKr = buildDigestCtx(morningKstFixture, { type: 'morning' }, 'kr', null);
  assert.equal(amEn.obs_time, 'Dec 1, 2026 · 23:00');
  assert.match(amEn.src_line, /card body Dec 1, 23:00 UTC/);
  assert.equal(amKr.obs_time, '2026.12.02 (수) 08:00');
  assert.match(amKr.src_line, /본문 조회 12\/02 08:00 KST/);
});

test('digest v3 ctx: ETF가 있어도 업비트 거래대금이 기본이고 조회 시각은 본문과 분리', () => {
  const data = { ...fixture, upbitVolume };
  const kr = buildDigestCtx(data, session, 'kr', null);
  assert.equal(kr.left_panel_mode, 'upbit');
  assert.equal(kr.times_differ, true);
  assert.equal(kr.korea_vol_rows[0].label, 'EUL · 오일러');
  assert.equal(kr.korea_vol_rows[0].vol, '1,693억 9,147만 원');
  assert.match(kr.left_basis, /11\/30 23:51 KST/);
  assert.match(kr.obs_time, /2026\.11\.28/);
  assert.match(kr.src_line, /본문 조회 11\/28 18:00 KST/);
  assert.match(kr.src_line, /업비트 거래대금 조회 11\/30 23:51 KST/);
  assert.ok(!kr.src_line.includes('Farside'));

  const en = buildDigestCtx(data, session, 'en', null);
  assert.equal(en.left_panel_mode, 'upbit');
  assert.equal(en.korea_vol_rows[0].label, 'EUL · Euler');
  assert.equal(en.korea_vol_rows[0].vol, 'KRW 169.4B');
  assert.equal(en.korea_vol_rows[2].vol, 'KRW 85.6B');
  assert.match(en.left_basis, /Nov 30, 14:51 UTC/);
  assert.match(en.src_line, /card body Nov 28, 09:00 UTC/);
  assert.match(en.src_line, /Upbit volume Nov 30, 14:51 UTC/);
  assert.ok(!JSON.stringify(en).includes('KST'), 'EN fallback must not leak KST');
  assert.ok(!/[가-힣]/.test(JSON.stringify(en)), 'EN ctx has no Korean');

  const sameMinute = buildDigestCtx({
    ...fixture,
    etf: null,
    upbitVolume: { ...upbitVolume, fetchedAt: '2026-11-28T09:00:40.000Z' },
  }, session, 'kr', null);
  assert.equal(sameMinute.times_differ, false);
  assert.ok(!sameMinute.src_line.includes('업비트 거래대금 조회'));
  assert.match(sameMinute.left_basis, /11\/28 18:00 KST/);
});

test('digest v3 ctx: 업비트 실패 시 ETF 시각을 본문 시각과 분리하고, 둘 다 없으면 [확인 필요]', () => {
  const etfAt = '2026-11-27T14:00:00.000Z'; // 2026-11-27 23:00 KST / 14:00 UTC
  const data = { ...fixture, etf: { ...fixture.etf, updatedAt: etfAt } };
  const kr = buildDigestCtx(data, session, 'kr', null);
  assert.equal(kr.left_panel_mode, 'etf');
  assert.match(kr.left_basis, /11\/27 23:00 KST/);
  assert.match(kr.obs_time, /2026\.11\.28/);
  assert.match(kr.src_line, /본문 조회 11\/28 18:00 KST/);
  assert.match(kr.src_line, /ETF 기준 11\/27 23:00 KST/);
  assert.equal(kr.upbit_missing, '');

  const en = buildDigestCtx(data, session, 'en', null);
  assert.match(en.left_basis, /Nov 27, 14:00 UTC/);
  assert.match(en.src_line, /card body Nov 28, 09:00 UTC/);
  assert.match(en.src_line, /ETF as of Nov 27, 14:00 UTC/);
  assert.ok(!JSON.stringify(en).includes('KST'));

  const neither = buildDigestCtx({ ...fixture, etf: null }, session, 'kr', null);
  assert.equal(neither.left_panel_mode, 'upbit_missing');
  assert.equal(neither.upbit_missing, '[확인 필요]');
  assert.equal(neither.etf_rows.length, 0);
  assert.match(neither.src_line, /업비트 거래대금 \[확인 필요\]/);
});

test('digest v3 ctx: 빈 데이터는 업비트 숫자를 만들지 않음', () => {
  const ctx = buildDigestCtx({}, session, 'kr', null);
  assert.equal(ctx.hero_value, '--');
  assert.equal(ctx.major_rows.length, 5);
  assert.equal(ctx.korea_vol_rows.length, 0);
  assert.equal(ctx.upbit_missing, '[확인 필요]');
  assert.equal(ctx.trend_rows.length, 3);
});

test('업비트 공개 API: KRW 마켓만 acc_trade_price_24h로 정렬하고, 일부 실패면 숫자를 버림', async () => {
  const markets = [
    { market: 'KRW-BTC', korean_name: '비트코인', english_name: 'Bitcoin' },
    { market: 'KRW-ETH', korean_name: '이더리움', english_name: 'Ethereum' },
    { market: 'BTC-ETH', korean_name: '이더리움', english_name: 'Ethereum' },
    { market: 'KRW-XRP', korean_name: '엑스알피', english_name: 'XRP' },
  ];
  const tickers = [
    { market: 'KRW-BTC', acc_trade_price_24h: 100 },
    { market: 'KRW-XRP', acc_trade_price_24h: 300 },
    { market: 'KRW-ETH', acc_trade_price_24h: 200 },
    { market: 'BTC-ETH', acc_trade_price_24h: 999999 },
  ];
  const calls = [];
  const result = await fetchUpbitKrwVolumeTop({
    now: () => new Date('2026-11-30T14:51:00.000Z'),
    chunkSize: 2,
    fetchJson: async (url) => {
      calls.push(url);
      if (url.endsWith('/market/all')) return markets;
      if (url.includes('KRW-BTC')) return tickers.filter(t => t.market === 'KRW-BTC' || t.market === 'KRW-ETH');
      if (url.includes('KRW-XRP')) return tickers.filter(t => t.market === 'KRW-XRP');
      return null;
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.fetchedAt, '2026-11-30T14:51:00.000Z');
  assert.deepEqual(result.rows.map(r => r.symbol), ['XRP', 'ETH', 'BTC']);
  assert.ok(calls.some(u => u.endsWith('/market/all')));
  assert.ok(calls.some(u => u.includes('/ticker?markets=KRW-')));

  const partial = await fetchUpbitKrwVolumeTop({
    chunkSize: 2,
    fetchJson: async (url) => {
      if (url.endsWith('/market/all')) return markets;
      if (url.includes('KRW-BTC')) return [{ market: 'KRW-BTC', acc_trade_price_24h: 100 }];
      return null;
    },
  });
  assert.equal(partial.ok, false);
  assert.deepEqual(partial.rows, []);
});

// ─── F&G 게이지 바늘 좌표 (레거시 analysis 카드 계약 유지) ──
test('fngNeedle: 0/50/100 좌표', () => {
  assert.deepEqual(fngNeedle(0), { x2: 25, y2: 80 });
  assert.deepEqual(fngNeedle(50), { x2: 75, y2: 30 });
  assert.deepEqual(fngNeedle(100), { x2: 125, y2: 80 });
});

// ─── 템플릿: digest v3 브랜치 렌더 + 기존 브랜치 하위호환 ─
test('템플릿: digest v3 브랜치 렌더 결과 브랜드 가이드북 규약 준수', async () => {
  const brandDir = resolveBrandDir();
  assert.ok(brandDir, 'coineasy_brand 디렉토리 존재');
  const tpl = await readFile(path.join(brandDir, 'templates', 'korea_card.html.j2'), 'utf8');
  const env = new nunjucks.Environment(null, { autoescape: true });
  const ctx = buildDigestCtx(fixture, session, 'kr', null);
  const html = env.renderString(tpl, { assets: 'file:///assets', ...ctx });
  assert.match(html, /coineasy-logo-2026\.svg/);
  assert.match(html, /easyboy-2026-reading\.png/);
  assert.match(html, /Pretendard-ExtraBold\.otf/);
  assert.match(html, /#FF6A00/);
  assert.match(html, /#FF8A1F/);
  assert.match(html, /#FFF8F0/);
  assert.match(html, /#07823F/);
  assert.match(html, /#DF303C/);
  assert.equal((html.match(/var\(--sub-orange\)/g) || []).length, 2);
  assert.match(html, /5만 9,521달러/);
  assert.match(html, /0\.9392달러/);
  assert.match(html, /\[확인 필요\]/);
  assert.match(html, /upbit-wordmark\.svg/);
  assert.match(html, /flag_kr\.png/);
  assert.match(html, /본문 조회 11\/28 18:00 KST/);
  assert.match(html, /3억 8,900만 달러/);
  assert.match(html, /현물 ETF/);
  assert.match(html, /coins\/eth\.png/);
  assert.match(html, /투자 조언 아님/);
  assert.ok(!html.includes('#F7931A'), 'digest card does not use bitcoin orange as a brand color');
  assert.ok(html.includes('/coins/btc.png'), 'verified coin logos render cleanly');
  assert.ok(!html.includes('$59,521'), 'KO card does not use the English price format');
  assert.ok(!html.includes('coin-badge'), 'missing official logos use the literal marker, not a drawn monogram');

  const normalCtx = buildDigestCtx({ ...fixture, upbitVolume }, session, 'kr', null);
  const normalHtml = env.renderString(tpl, { assets: 'file:///assets', ...normalCtx });
  assert.match(normalHtml, /upbit-wordmark\.svg/);
  assert.match(normalHtml, /EUL/);
  assert.match(normalHtml, /1,693억 9,147만 원/);
  assert.match(normalHtml, /업비트 거래대금 조회 11\/30 23:51 KST/);
  assert.ok(!normalHtml.includes('3억 8,900만 달러'));
  assert.ok(!normalHtml.includes('현물 ETF'));

  const fallbackCtx = buildDigestCtx({ ...fixture, upbitVolume }, session, 'en', null);
  const fallbackHtml = env.renderString(tpl, { assets: 'file:///assets', ...fallbackCtx });
  assert.match(fallbackHtml, /upbit-wordmark\.svg/);
  assert.match(fallbackHtml, /flag_kr\.png/);
  assert.match(fallbackHtml, /Observed at \(UTC\)/);
  assert.match(fallbackHtml, /Nov 28, 2026 · 09:00/);
  assert.match(fallbackHtml, /Upbit volume Nov 30, 14:51 UTC/);
  assert.match(fallbackHtml, /\[확인 필요\]/);
  assert.ok(!fallbackHtml.includes('KST'), 'EN rendered HTML has zero KST');
  assert.ok(!fallbackHtml.includes('US spot ETF'));
  assert.ok(!html.includes('easyboy_bull.png'), 'no legacy 2D pixel bull');
  assert.ok(!html.includes('easyboy_bear.png'), 'no legacy 2D pixel bear');
  assert.ok(!html.includes('Binance CEX'), 'no CEX in DeFi movers');
  assert.ok(!/GTM Agency/i.test(html), 'no banned slogan');
  const logo = await readFile(path.join(brandDir, 'assets/brand/coineasy-logo-2026.svg'), 'utf8');
  assert.match(logo, /id="symbol"[^>]*fill="#FF6A00"/);
  assert.match(logo, /fill="#1A1714"/);
  assert.ok(!logo.includes('#F7931A'));
  const upbitMark = await readFile(path.join(brandDir, 'assets/brand/upbit-wordmark.svg'), 'utf8');
  assert.match(upbitMark, /#0062DF/);
  assert.match(upbitMark, /#023F97/);
});

test('김프 카드: 브리핑과 같은 시스템, 형식 B, 공식 로고', () => {
  const priced = {
    ...fixture,
    kimchi: {
      premium: '-0.82',
      krwRate: '1,357',
      upbitBtcKrw: '80,543,210',
      binanceBtcUsd: '59521.40',
    },
  };
  assert.equal(fmtKrwKo(80543210), '8,054만 3,210원');
  assert.equal(fmtKrwKo(150000000), '1억 5,000만 원');
  const kr = buildKimchiCtx(priced, session, 'kr');
  assert.equal(kr.card_type, 'kimchi');
  assert.equal(kr.card_w, 1080);
  assert.equal(kr.card_h, 1350);
  assert.equal(kr.premium_value, `${MINUS}0.82%`);
  assert.equal(kr.premium_state, 'down');
  assert.equal(kr.upbit_price, '8,054만 3,210원');
  assert.equal(kr.global_price, '5만 9,521달러');
  assert.equal(kr.fx_value, '1,357원');
  assert.match(kr.obs_time, /2026\.11\.28/);
  assert.match(kr.headline, /5만 9,521달러|국내 비트코인이 더 싸요/);

  const en = buildKimchiCtx(priced, session, 'en');
  assert.equal(en.upbit_price, '₩80,543,210');
  assert.equal(en.global_price, '$59,521');
  assert.equal(en.fx_value, '₩1,357');
  assert.equal(en.premium_value, `${MINUS}0.82%`);
  assert.ok(!/[가-힣]/.test(JSON.stringify(en)), 'EN kimchi ctx has no Korean');
  assert.ok(!JSON.stringify(en).includes('KST'));
});

test('템플릿: 김프 카드는 브리핑 패밀리로 렌더되고, 레거시 색 계약은 daily에 남는다', async () => {
  const brandDir = resolveBrandDir();
  const tpl = await readFile(path.join(brandDir, 'templates', 'korea_card.html.j2'), 'utf8');
  const env = new nunjucks.Environment(null, { autoescape: true });
  const priced = {
    ...fixture,
    kimchi: {
      premium: '-0.82',
      krwRate: '1,357',
      upbitBtcKrw: '80543210',
      binanceBtcUsd: '59521.40',
    },
  };
  const krHtml = env.renderString(tpl, { assets: 'file:///assets', ...buildKimchiCtx(priced, session, 'kr') });
  assert.match(krHtml, /coineasy-logo-2026\.svg/);
  assert.match(krHtml, /easyboy-2026-reading\.png/);
  assert.match(krHtml, /Pretendard-ExtraBold\.otf/);
  assert.match(krHtml, /upbit-wordmark\.svg/);
  assert.match(krHtml, /flag_kr\.png/);
  assert.match(krHtml, /coins\/btc\.png/);
  assert.match(krHtml, /coins\/usdt\.png/);
  assert.match(krHtml, /8,054만 3,210원/);
  assert.match(krHtml, /5만 9,521달러/);
  assert.match(krHtml, /\[확인 필요\]/);
  assert.ok(!krHtml.includes('easyboy_plain.png'));
  assert.ok(!krHtml.includes('#F7931A'));
  assert.ok(!krHtml.includes('coin-badge'));
  const enHtml = env.renderString(tpl, { assets: 'file:///assets', ...buildKimchiCtx(priced, session, 'en') });
  assert.match(enHtml, /\$59,521/);
  assert.match(enHtml, /₩80,543,210/);
  assert.ok(!enHtml.includes('KST'));
  assert.ok(!enHtml.includes('easyboy_plain.png'));

  const html = env.renderString(tpl, {
    assets: 'file:///assets',
    card_type: 'daily',
    kicker: 'KIMCHI CHECK · BTC',
    headline: 'daily',
    mascot: 'easyboy_plain',
    mascot_tag: 'KIMCHI CHECK',
  });
  assert.match(html, /KOREA INSIGHTS/);
  assert.match(html, /flag_kr\.png/);
  assert.match(html, /easyboy_plain\.png/);
  assert.match(html, /KIMCHI CHECK · BTC/);
  assert.match(html, /--orange:\s*#FF6A00/);
  assert.match(html, /--sub-orange:\s*#FF8A1F/);
  assert.match(html, /--btc:\s*#F7931A/);
  assert.ok(!/--orange:\s*#F7931A/.test(html), 'brand token is no longer bitcoin orange');
  assert.match(html, /\.kicker\{[^}]*color:var\(--sub-orange\)/);
  assert.match(html, /\.kicker:before\{[^}]*background:var\(--sub-orange\)/);
  assert.match(html, /\.ibox\{[^}]*border-left:8px solid var\(--sub-orange\)/);
  assert.ok(!/\.mascot-tag\{[^}]*sub-orange/.test(html));
  assert.ok(!/\.ibox \.il\{[^}]*sub-orange/.test(html));
  assert.ok(!/\.gtag\{[^}]*sub-orange/.test(html));
  assert.ok(!/\.flowtxt \.chip\{[^}]*#FF8A1F/.test(html));
  assert.deepEqual(html.match(/#F7931A/g) || [], ['#F7931A']);
  const analysis = env.renderString(tpl, {
    assets: 'file:///assets',
    card_type: 'analysis',
    fng_value: '9',
    fng_label: 'EXTREME FEAR',
    fng_x2: 40,
    fng_y2: 70,
  });
  assert.match(analysis, /stop-color="var\(--btc\)"/);
  assert.deepEqual(analysis.match(/#F7931A/g) || [], ['#F7931A']);
});

test('공식 코인 로고 하이드레이터: 로컬 미번들 종목(EUL·EVAA·XTEN) 원천 공식 PNG 검증 및 동명이인 티커 보호', async () => {
  const brandDir = resolveBrandDir();
  const validPng = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000000020001e221bc330000000049454e44ae426082',
    'hex'
  );

  assert.equal(resolveBundledCoinLogoFile('OP', 'Optimism', brandDir), 'op.png');
  assert.equal(resolveBundledCoinLogoFile('OP', 'Overpowered Meme Token', brandDir), null);

  const sampleData = {
    ...fixture,
    etf: null,
    upbitVolume: {
      ok: true,
      fetchedAt: '2026-12-01T09:00:01.000Z',
      rows: [
        { symbol: 'EUL', korean: '오일러', english: 'Euler', volumeKrw: 179300000000, logoUrl: 'https://static.upbit.com/logos/EUL.png' },
        { symbol: 'BTC', korean: '비트코인', english: 'Bitcoin', volumeKrw: 117800000000, logoUrl: 'https://static.upbit.com/logos/BTC.png' },
        { symbol: 'USDT', korean: '테더', english: 'Tether', volumeKrw: 114100000000, logoUrl: 'https://static.upbit.com/logos/USDT.png' },
      ],
    },
    trending: [
      { symbol: 'EVAA', name: 'EVAA Protocol', priceChange24h: '80.85', logoUrl: 'https://assets.coingecko.com/coins/images/1/large/evaa.png' },
      { symbol: 'XTEN', name: 'Extended', priceChange24h: '0.00', logoUrl: 'https://assets.coingecko.com/coins/images/2/large/xten.png' },
      { symbol: 'PENGU', name: 'Pudgy Penguins', priceChange24h: '3.63', logoUrl: 'https://assets.coingecko.com/coins/images/3/large/pengu.png' },
    ],
  };

  const fetchedUrls = [];
  await hydrateOfficialCoinLogos(sampleData, {
    brandDir,
    cache: false,
    fetchImpl: async (url) => {
      fetchedUrls.push(url);
      return {
        ok: true,
        arrayBuffer: async () => validPng.buffer.slice(validPng.byteOffset, validPng.byteOffset + validPng.byteLength),
      };
    },
  });

  assert.ok(fetchedUrls.includes('https://static.upbit.com/logos/EUL.png'));
  assert.ok(fetchedUrls.includes('https://assets.coingecko.com/coins/images/1/large/evaa.png'));
  assert.ok(fetchedUrls.includes('https://assets.coingecko.com/coins/images/2/large/xten.png'));
  assert.ok(!fetchedUrls.some(u => u.includes('BTC.png') || u.includes('pengu.png')));

  const enCtx = buildDigestCtx(sampleData, session, 'en', null);
  assert.ok(enCtx.major_rows.every(r => r.logo_file), '모든 주요 코인은 공식 로고 보유');
  assert.match(enCtx.korea_vol_rows[0].logo_data_uri, /^data:image\/png;base64,/);
  assert.equal(enCtx.korea_vol_rows[1].logo_file, 'btc.png');
  assert.equal(enCtx.korea_vol_rows[2].logo_file, 'usdt.png');
  assert.match(enCtx.trend_rows[0].logo_data_uri, /^data:image\/png;base64,/);
  assert.match(enCtx.trend_rows[1].logo_data_uri, /^data:image\/png;base64,/);
  assert.equal(enCtx.trend_rows[2].logo_file, 'pengu.png');

  const tpl = await readFile(path.join(brandDir, 'templates', 'korea_card.html.j2'), 'utf8');
  const env = new nunjucks.Environment(null, { autoescape: true });
  const html = env.renderString(tpl, { assets: 'file:///assets', ...enCtx });
  assert.equal((html.match(/<img class="coin-logo/g) || []).length, 13);
  assert.equal((html.match(/<span class="coin-badge/g) || []).length, 0);

  const missingLogo = buildDigestCtx({
    ...fixture,
    upbitVolume,
    trending: [{ symbol: 'ZZZZ', name: 'Unlisted Project', priceChange24h: '1.20' }],
  }, session, 'en', null);
  assert.equal(missingLogo.trend_rows[0].logo_file, null);
  assert.equal(missingLogo.trend_rows[0].logo_data_uri, null);
  const missingHtml = env.renderString(tpl, { assets: 'file:///assets', ...missingLogo });
  assert.match(missingHtml, /\[확인 필요\][\s\S]*ZZZZ|ZZZZ[\s\S]*\[확인 필요\]/);
  assert.ok(!missingHtml.includes('coin-badge'));
  assert.ok(!missingHtml.includes('/coins/zzzz.png'));
});
