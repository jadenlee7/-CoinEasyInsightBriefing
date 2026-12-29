// 브랜드 v3 카드/캡션 정책 테스트 (node --test)
// 렌더(chromium) 없이 검증 가능한 항목: footer 규약, EN 컴포저 규칙, v3 digest ctx 매핑, 템플릿 렌더 문자열, 레거시 하위호환.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'fs/promises';
import path from 'path';
import nunjucks from 'nunjucks';

// generator.js는 모듈 로드 시 Anthropic 클라이언트를 만들므로 더미 키 주입
process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || 'test-dummy-key';

const { BRIEFING_FOOTER_HTML, briefingTimeGuide, buildFallbackTelegramBriefing } = await import('./generator.js');
const {
  composeEnglishDigest,
  formatCashtag,
  applyInlineCashtags,
  MAX_LINE_LEN,
  MAX_TOTAL_LEN,
} = await import('./social-composer.js');
const { buildDigestCtx, fngNeedle, fmtEtfFlow, fmtPct, fmtPrice, fmtUsdKo, fmtUpbitVolumeKo, fmtUpbitVolumeEn, resolveBrandDir, digestHeaderTime, selectDigestEasyBoy, DIGEST_V2_CHARACTERS } = await import('./brand-card.js');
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

test('digest v3 ctx: KR 매핑 (형식 B · KST 시각 · ETF 기본 · BTC 변동률 일치)', () => {
  const ctx = buildDigestCtx(fixture, session, 'kr', null);
  assert.equal(ctx.card_type, 'digest');
  assert.equal(ctx.card_w, 1080);
  assert.equal(ctx.card_h, 1350);
  assert.equal(ctx.obs_label, '조회 시각 기준 (KST)');
  assert.equal(ctx.obs_time, '2026.11.28 (토) 18:00');
  assert.equal(ctx.kicker, '코인이지 데일리 · 저녁 시황');
  assert.equal(ctx.header_time, '2026년 11월 28일 · 18:00 KST');
  assert.equal(ctx.series_pill, '코인이지 데일리 · 마켓 브리프');
  assert.equal(ctx.easyboy_file, '08_macro_explainer.png');
  assert.match(ctx.src_line, /조회 11\/28 18:00 KST$/);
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
  assert.equal(ctx.etf_rows[0].val, `${MINUS}3억 8,900만 달러`);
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
  assert.equal(ctx.header_time, 'Nov 28, 2026 · 18:00 KST');
  assert.equal(ctx.kicker, 'COINEASY DAILY · MARKET BRIEF');
  assert.match(ctx.src_line, /Nov 28, 09:00 UTC$/);
  assert.equal(digestHeaderTime('en', fixture.timestamp), 'Nov 28, 2026 · 18:00 KST');
  assert.equal(ctx.headline, 'Bitcoin slips to $59,521 in extreme fear');
  assert.equal(ctx.major_rows[0].price, '$59,521');
  assert.equal(ctx.kimchi_tag, 'Near parity');
  assert.equal(ctx.fng_label, 'Extreme fear');
  assert.equal(ctx.left_panel_mode, 'etf');
  assert.equal(ctx.left_title, 'US spot ETF net flow');
  assert.equal(ctx.etf_rows[0].val, `${MINUS}$389.0M`);
  assert.equal(ctx.nfa_line, 'Not financial advice');
  assert.ok(!/[가-힣]/.test(JSON.stringify(ctx)), 'EN ctx has no Korean');

  // KST 08:00 아침 슬롯(= 전날 23:00 UTC) 날짜 경계 검증
  const morningKstFixture = { ...fixture, timestamp: '2026-12-01T23:00:00.000Z' };
  const amEn = buildDigestCtx(morningKstFixture, { type: 'morning' }, 'en', null);
  const amKr = buildDigestCtx(morningKstFixture, { type: 'morning' }, 'kr', null);
  assert.equal(amEn.obs_time, 'Dec 1, 2026 · 23:00');
  assert.match(amEn.src_line, /Dec 1, 23:00 UTC$/);
  assert.equal(amKr.obs_time, '2026.12.02 (수) 08:00');
  assert.match(amKr.src_line, /조회 12\/02 08:00 KST$/);
});

test('digest v3 ctx: ETF 미수신 시 업비트 거래대금 폴백 및 EN UTC 통일', () => {
  const data = { ...fixture, etf: null, upbitVolume };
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
  assert.match(en.header_time, /KST$/);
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

// ─── KO 부제 아래 영어 한 줄 제거 / EN 요약은 subtitle 유지 ─
const REMOVED_KO_EN_LINE = 'Bitcoin falls 3.48% over 24h as Korea premium stays flat at +0.02%.';

function assertNoKoreanEnglishSummary(ctx) {
  assert.equal(ctx.lang_attr, 'ko');
  assert.equal(ctx.en_sub, '');
  assert.ok(!ctx.subtitle.includes('Bitcoin'));
  assert.ok(!JSON.stringify(ctx).includes(REMOVED_KO_EN_LINE));
  assert.ok(!JSON.stringify(ctx).includes('Korea premium stays'));
  assert.ok(!JSON.stringify(ctx).includes('Daily snapshot of major crypto'));
}

test('digest v3: 한국어 카드는 부제 아래 영어 요약이 없고, 영어 카드 요약은 subtitle에 남는다', async () => {
  const brandDir = resolveBrandDir();
  const tpl = await readFile(path.join(brandDir, 'templates', 'digest_v2.html.j2'), 'utf8');
  assert.ok(!tpl.includes('en_sub'), 'digest template no longer prints the English summary slot');
  assert.ok(!tpl.includes('en-sub'), 'digest template has no English-summary class or spacer');
  assert.match(tpl, /<p class="subtitle">\{\{ subtitle \}\}<\/p>/);

  const env = new nunjucks.Environment(null, { autoescape: true });
  const upbitData = { ...fixture, etf: null, upbitVolume };

  const kr = buildDigestCtx(upbitData, session, 'kr', null);
  assertNoKoreanEnglishSummary(kr);
  assert.equal(kr.subtitle, '주요 코인 5종이 24시간 동안 나란히 내렸고, 국내외 가격 차이는 거의 없어요.');
  const krHtml = env.renderString(tpl, {
    assets: 'file:///assets',
    ...kr,
    en_sub: REMOVED_KO_EN_LINE,
  });
  assert.match(krHtml, /주요 코인 5종이 24시간 동안 나란히 내렸고/);
  assert.ok(!krHtml.includes('class="en-sub"'));
  assert.ok(!krHtml.includes(REMOVED_KO_EN_LINE));
  assert.ok(!krHtml.includes('Bitcoin falls'));

  const en = buildDigestCtx(upbitData, session, 'en', null);
  assert.equal(en.lang_attr, 'en');
  assert.equal(en.en_sub, '');
  assert.equal(en.subtitle, 'All five major assets fell over 24h while Korea traded in line with global prices.');
  assert.equal(en.headline, 'Bitcoin slips to $59,521 in extreme fear');
  const enHtml = env.renderString(tpl, { assets: 'file:///assets', ...en });
  assert.match(enHtml, /All five major assets fell over 24h while Korea traded in line with global prices\./);
  assert.match(enHtml, /Bitcoin slips to <span class="accent">\$59,521<\/span> in extreme fear/);
  assert.ok(!enHtml.includes('class="en-sub"'));
  assert.ok(!/[가-힣]/.test(enHtml.replace(/Pretendard/g, '')), 'EN render has no Korean');

  const allUp = {
    ...fixture,
    market: fixture.market.map(c => ({ ...c, change24h: '1.20' })),
  };
  const krUp = buildDigestCtx(allUp, session, 'kr', null);
  const enUp = buildDigestCtx(allUp, session, 'en', null);
  assertNoKoreanEnglishSummary(krUp);
  assert.equal(krUp.subtitle, '주요 코인 5종이 24시간 동안 나란히 올랐고, 국내외 가격 차이는 거의 없어요.');
  assert.equal(enUp.subtitle, 'All five major assets rose over 24h while Korea traded in line with global prices.');
  assert.equal(enUp.en_sub, '');

  const mixed = {
    ...fixture,
    market: fixture.market.map(c => ({
      ...c,
      change24h: c.symbol === 'ETH' || c.symbol === 'SOL' ? '1.10' : '-1.10',
    })),
  };
  const krMixed = buildDigestCtx(mixed, session, 'kr', null);
  const enMixed = buildDigestCtx(mixed, session, 'en', null);
  assertNoKoreanEnglishSummary(krMixed);
  assert.equal(krMixed.subtitle, '주요 코인 5종 중 2종 상승·3종 하락으로 엇갈렸고, 국내외 가격 차이는 거의 없어요.');
  assert.equal(enMixed.subtitle, 'Major assets traded mixed (2 up, 3 down) while Korea traded in line with global prices.');
  assert.equal(enMixed.en_sub, '');

  const premium = buildDigestCtx({
    ...fixture,
    kimchi: { premium: '1.20', krwRate: '1,357' },
  }, session, 'kr', null);
  assertNoKoreanEnglishSummary(premium);
  assert.match(premium.subtitle, /국내 가격은 해외보다 \+1\.20% 높아요\./);

  const emptyKr = buildDigestCtx({}, session, 'kr', null);
  const emptyEn = buildDigestCtx({}, session, 'en', null);
  assert.equal(emptyKr.en_sub, '');
  assert.equal(emptyKr.subtitle, '주요 5개 코인의 24시간 변동률과 국내외 가격 차이를 한눈에 정리했어요.');
  assert.equal(emptyEn.en_sub, '');
  assert.equal(emptyEn.subtitle, 'Tracking 24h moves across top five assets and South Korean spot flows.');
});

// ─── 템플릿: digest v3 브랜치 렌더 + 기존 브랜치 하위호환 ─
test('템플릿: digest v3 브랜치 렌더 결과 브랜드 가이드북 규약 준수', async () => {
  const brandDir = resolveBrandDir();
  assert.ok(brandDir, 'coineasy_brand 디렉토리 존재');
  const tpl = await readFile(path.join(brandDir, 'templates', 'digest_v2.html.j2'), 'utf8');
  const env = new nunjucks.Environment(null, { autoescape: true });
  const ctx = buildDigestCtx(fixture, session, 'kr', null);
  const html = env.renderString(tpl, { assets: 'file:///assets', ...ctx });
  assert.match(html, /coineasy-logo-2026\.svg/);
  assert.match(html, /08_macro_explainer\.png/);
  assert.match(html, /Pretendard-ExtraBold\.otf/);
  assert.match(html, /#FF6A00/);
  assert.match(html, /#FFF8EF/);
  assert.match(html, /#07823F/);
  assert.match(html, /#DF303C/);
  assert.match(html, /5만 9,521달러/);
  assert.match(html, /0\.9392달러/);
  assert.match(html, /3억 8,900만 달러/);
  assert.match(html, /조회 11\/28 18:00 KST/);
  assert.match(html, /투자 조언 아님/);
  assert.match(html, /\$BTC/);
  assert.ok(!html.includes('#F7931A'), 'digest card does not use bitcoin orange as a brand color');
  assert.ok(html.includes('/coins/btc.png'), 'verified coin logos render cleanly');
  assert.ok(!html.includes('$59,521'), 'KO card does not use the English price format');

  const fallbackCtx = buildDigestCtx({ ...fixture, etf: null, upbitVolume }, session, 'en', null);
  const fallbackHtml = env.renderString(tpl, { assets: 'file:///assets', ...fallbackCtx });
  assert.match(fallbackHtml, /upbit-wordmark\.svg/);
  assert.match(fallbackHtml, /Nov 28, 2026 · 18:00 KST/);
  assert.match(fallbackHtml, /KRW 24h volume/);
  assert.ok(!html.includes('easyboy_bull.png'), 'no legacy 2D pixel bull');
  assert.ok(!html.includes('easyboy_bear.png'), 'no legacy 2D pixel bear');
  assert.ok(!html.includes('easyboy-2026-'), 'digest card uses only Muse 2.0 v2 characters');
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

test('템플릿: 기존 kimchi 브랜치 하위호환 (무수정 확인)', async () => {
  const brandDir = resolveBrandDir();
  const tpl = await readFile(path.join(brandDir, 'templates', 'korea_card.html.j2'), 'utf8');
  const env = new nunjucks.Environment(null, { autoescape: true });
  const html = env.renderString(tpl, {
    assets: 'file:///assets',
    card_type: 'kimchi',
    series: 'KOREA INSIGHTS',
    date_label: 'Jul 5, 2026',
    kicker: 'KIMCHI CHECK · BTC',
    hero_value: '-0.8',
    hero_unit: '%',
    hero_state: 'down',
    hero_tag: 'DISCOUNT',
    insight: 'test insight',
    stats: [{ label: 'UPBIT BTC/KRW', value: '₩150M' }],
    mascot: 'easyboy_plain',
    mascot_tag: 'KIMCHI CHECK',
  });
  assert.match(html, /KOREA INSIGHTS/);
  assert.match(html, /flag_kr\.png/);          // badge_flag 기본값 true 유지
  assert.match(html, /easyboy_plain\.png/);    // mascot 렌더 유지
  assert.match(html, /KIMCHI CHECK · BTC/);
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

  const tpl = await readFile(path.join(brandDir, 'templates', 'digest_v2.html.j2'), 'utf8');
  const env = new nunjucks.Environment(null, { autoescape: true });
  const html = env.renderString(tpl, { assets: 'file:///assets', ...enCtx });
  assert.equal((html.match(/<img class="coin-logo/g) || []).length, 11);
  assert.equal((html.match(/<span class="coin-badge/g) || []).length, 0);

  const { composeVerifiedMentionsFromText } = await import('./social-composer.js');
  const morningWaveCtx = buildDigestCtx({ ...fixture, market: [{ symbol: 'BTC', name: 'Bitcoin', price: 61000, change24h: '0.4' }], fearGreed: { value: '48', label: 'Neutral' } }, { type: 'morning' }, 'en', null);
  assert.equal(morningWaveCtx.easyboy_file, '07_daily_brief.png');

  const fearReboundCtx = buildDigestCtx({ ...fixture, market: [{ symbol: 'BTC', name: 'Bitcoin', price: 60840, change24h: '2.29' }], fearGreed: { value: '11', label: 'Extreme Fear' } }, { type: 'evening' }, 'en', null);
  assert.equal(fearReboundCtx.easyboy_file, '01_nansen_smart_money.png');

  const bullRunCtx = buildDigestCtx({ ...fixture, market: [{ symbol: 'BTC', name: 'Bitcoin', price: 64000, change24h: '2.8' }], fearGreed: { value: '62', label: 'Greed' } }, { type: 'morning' }, 'en', null);
  assert.equal(bullRunCtx.easyboy_file, '12_narrative_tv.png');
  assert.ok(DIGEST_V2_CHARACTERS.includes(selectDigestEasyBoy(null, false, 50, { type: 'evening' }, brandDir).file));

  const sampleDigestText = composeEnglishDigest(sampleData, session);
  const mentions = composeVerifiedMentionsFromText(sampleDigestText);
  assert.equal(mentions, 'Ecosystems in focus: @Official_Upbit @eulerfinance @Tether_to @pudgypenguins');
});

test('digest v2: 긴 헤드라인과 긴 토큰 이름을 자르지 않고 템플릿에 남긴다', async () => {
  const brandDir = resolveBrandDir();
  const tpl = await readFile(path.join(brandDir, 'templates', 'digest_v2.html.j2'), 'utf8');
  const env = new nunjucks.Environment(null, { autoescape: true });
  const longName = 'World Liberty Financial Governance Token';
  const data = {
    ...fixture,
    etf: null,
    upbitVolume,
    trending: [
      { symbol: 'WLFI', name: longName, priceChange24h: '-51.74' },
      { symbol: 'USD1', name: 'USD1', priceChange24h: '-0.41' },
      { symbol: 'BTC', name: 'Bitcoin', priceChange24h: '-3.55' },
    ],
  };
  const en = buildDigestCtx(data, session, 'en', null);
  en.headline = 'Bitcoin slips to $59,521 in extreme fear after a long overnight selloff across majors';
  en.headline_html = en.headline;
  en.subtitle = 'All five major assets fell over 24h while Korea traded in line with global prices and liquidity stayed thin.';
  const html = env.renderString(tpl, { assets: 'file:///assets', ...en });
  assert.match(html, /Bitcoin slips to \$59,521 in extreme fear after a long overnight selloff across majors/);
  assert.ok(!html.includes('World Liberty Financial Governance Token'), 'bottom pair drops long token names');
  assert.match(html, /\$WLFI/);
  assert.ok(!html.includes('$XRP</span>\n          <span class="m-name">XRP</span>'), 'majors hide a name that only repeats the ticker');
  assert.ok(html.includes('keep-all'));
});

test('시황 시점 안내: 한국 시간대와 요일에 맞는다', () => {
  const at = iso => briefingTimeGuide(new Date(iso));
  const tueAm = at('2026-12-22T08:00:00+09:00');
  assert.match(tueAm, /아침 글/);
  assert.doesNotMatch(tueAm, /주말 글|직전 거래일/);
  assert.match(at('2026-12-22T18:00:00+09:00'), /저녁 글/);
  // 토요일 아침은 금요일 미국장 직후라 ETF가 최신이다
  const satAm = at('2026-12-19T08:00:00+09:00');
  assert.match(satAm, /주말 글/);
  assert.doesNotMatch(satAm, /직전 거래일/);
  assert.match(at('2026-12-20T18:00:00+09:00'), /주말 글[\s\S]*쉬는 날/);
  assert.match(at('2026-12-21T08:00:00+09:00'), /밤사이 미국 증시와 ETF는 쉬었다/);
});
