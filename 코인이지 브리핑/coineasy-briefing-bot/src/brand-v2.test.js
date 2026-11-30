// 브랜드 v3 카드/캡션 정책 테스트 (node --test)
// 렌더(chromium) 없이 검증 가능한 항목: footer 규약, EN 컴포저 규칙, v3 digest ctx 매핑, 템플릿 렌더 문자열, 레거시 하위호환.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'fs/promises';
import path from 'path';
import nunjucks from 'nunjucks';

// generator.js는 모듈 로드 시 Anthropic 클라이언트를 만들므로 더미 키 주입
process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || 'test-dummy-key';

const { BRIEFING_FOOTER_HTML } = await import('./generator.js');
const { composeEnglishDigest, MAX_LINE_LEN, MAX_TOTAL_LEN } = await import('./social-composer.js');
const { buildDigestCtx, fngNeedle, fmtEtfFlow, fmtPct, fmtPrice, resolveBrandDir } = await import('./brand-card.js');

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

test('EN 컴포저: 전부 영어 (한글 없음) + 핵심 데이터 포함', () => {
  const text = composeEnglishDigest(fixture, session);
  assert.ok(!/[가-힣]/.test(text), 'no Korean characters');
  assert.match(text, /BTC \$59,521/);
  assert.match(text, /Kimchi premium/);
  assert.match(text, /Fear and Greed at 9/);
});

test('EN 컴포저: 데이터 없어도 안전', () => {
  const text = composeEnglishDigest({}, { type: 'evening' });
  assert.ok(text.length > 0);
  assert.match(text, /Korea evening check/);
});

// ─── 숫자 포맷 (진짜 마이너스 −, 한국어 만 단위 달러, ETF 억·만 달러 표기) ────
test('숫자 포맷: 음수는 U+2212 마이너스(−), 한국어 현재가 만 단위, ETF 억·만 달러 환산', () => {
  assert.equal(fmtPct('-3.48'), `${MINUS}3.48%`);
  assert.equal(fmtPct('2.14'), '+2.14%');
  assert.equal(fmtPrice(59521, true), '5만 9,521달러');
  assert.equal(fmtPrice(108423, true), '10만 8,423달러');
  assert.equal(fmtPrice(60000, true), '6만 달러');
  assert.equal(fmtPrice(1651, true), '1,651달러');
  assert.equal(fmtPrice(70.96, true), '70.96달러');
  assert.equal(fmtPrice(0.9392, true), '0.9392달러');
  assert.equal(fmtPrice(59521, false), '$59,521');
  assert.equal(fmtPrice(0.9392, false), '$0.9392');
  assert.equal(fmtEtfFlow(-389.0, true), `${MINUS}3억 8,900만 달러`);
  assert.equal(fmtEtfFlow(-69.4, true), `${MINUS}6,940만 달러`);
  assert.equal(fmtEtfFlow(100.0, true), '+1억 달러');
  assert.equal(fmtEtfFlow(-389.0, false), `${MINUS}$389.0M`);
});

// ─── digest v3 ctx 매핑 ──────────────────────────────
test('digest v3 ctx: KR 매핑 (1080x1350 · 만 단위 · ETF · BTC 변동률 일치)', () => {
  const ctx = buildDigestCtx(fixture, session, 'kr', null);
  assert.equal(ctx.card_type, 'digest');
  assert.equal(ctx.card_w, 1080);
  assert.equal(ctx.card_h, 1350);
  assert.equal(ctx.headline, '비트코인 5만 9,521달러, 극단적 공포 속 하락');
  assert.equal(ctx.major_rows.length, 5);
  assert.equal(ctx.major_rows[0].price, '5만 9,521달러');
  assert.equal(ctx.major_rows[3].price, '0.9392달러');
  assert.equal(ctx.kimchi_tag, '거의 같음');
  assert.equal(ctx.kimchi_state_cls, 'flat');
  assert.equal(ctx.fng_label, '극단적 공포');
  assert.equal(ctx.left_panel_mode, 'etf');
  assert.equal(ctx.etf_rows[0].val, `${MINUS}3억 8,900만 달러`);
  // 트렌딩에 등장한 BTC가 상단 주요 코인 표의 -3.48%와 정확히 일치해야 함
  const btcMajor = ctx.major_rows.find(r => r.symbol === 'BTC');
  const btcTrend = ctx.trend_rows.find(r => r.name === 'BTC');
  assert.equal(btcMajor.chg, `${MINUS}3.48%`);
  assert.equal(btcTrend.chg, `${MINUS}3.48%`);
  assert.equal(ctx.nfa_line, '투자 조언 아님');
});

test('digest v3 ctx: EN 매핑 (한글 없음)', () => {
  const ctx = buildDigestCtx(fixture, session, 'en', null);
  assert.equal(ctx.card_w, 1080);
  assert.equal(ctx.card_h, 1350);
  assert.equal(ctx.headline, 'Bitcoin slips to $59,521 in extreme fear');
  assert.equal(ctx.kimchi_tag, 'Near parity');
  assert.equal(ctx.fng_label, 'Extreme fear');
  assert.equal(ctx.etf_rows[0].val, `${MINUS}$389.0M`);
  assert.equal(ctx.nfa_line, 'Not financial advice');
  assert.ok(!/[가-힣]/.test(JSON.stringify(ctx)), 'EN ctx has no Korean');
});

test('digest v3 ctx: ETF 데이터 없을 때 업비트 원화 거래대금 상위 3종 폴백', () => {
  const noEtfData = {
    ...fixture,
    etf: null,
    korea: {
      volumeTop10: [
        { symbol: 'XRP', korean: '엑스알피', volume: '₩4,120억' },
        { symbol: 'BTC', korean: '비트코인', volume: '₩3,580억' },
        { symbol: 'DOGE', korean: '도지코인', volume: '₩1,940억' },
      ],
    },
  };
  const ctx = buildDigestCtx(noEtfData, { type: 'morning' }, 'kr', null);
  assert.equal(ctx.left_panel_mode, 'korea_vol');
  assert.equal(ctx.left_title, '국내 원화 거래대금 상위');
  assert.equal(ctx.korea_vol_rows.length, 3);
  assert.equal(ctx.korea_vol_rows[0].symbol, 'XRP');
  assert.equal(ctx.korea_vol_rows[0].vol, '₩4,120억');
});

test('digest v3 ctx: 빈 데이터 안전 (placeholder)', () => {
  const ctx = buildDigestCtx({}, session, 'kr', null);
  assert.equal(ctx.hero_value, '--');
  assert.equal(ctx.major_rows.length, 5);
  assert.equal(ctx.korea_vol_rows.length, 3);
  assert.equal(ctx.trend_rows.length, 3);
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
  assert.match(html, /5만 9,521달러/);
  assert.match(html, /0\.9392달러/);
  assert.match(html, /투자 조언 아님/);
  assert.ok(!html.includes('easyboy_bull.png'), 'no legacy 2D pixel bull');
  assert.ok(!html.includes('easyboy_bear.png'), 'no legacy 2D pixel bear');
  assert.ok(!html.includes('Binance CEX'), 'no CEX in DeFi movers');
  assert.ok(!/GTM Agency/i.test(html), 'no banned slogan');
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
