import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import {
  buildNarrationSegments, assertSceneTtsDurations, SCENE_DURATIONS, SCENE_STARTS,
} from './youtube-editorial-copy.js';
import {
  fitText, wrapText, loadBrandAssets, renderFrame, metricTimestamp, generateEditorialShort,
  englishSubtitle, mentionedTickers, measureSceneLayout,
} from './youtube-editorial-generator.js';
import { rendererSmokeFixture } from './youtube-editorial-renderer-fixture.js';

test('synthetic private fixtures cannot enter the production render mode', async () => {
  await assert.rejects(() => generateEditorialShort(rendererSmokeFixture()), /privatePreview/);
});

test('five exact approved voice segments and a silent final CTA are mandatory', () => {
  const payload = rendererSmokeFixture();
  assert.equal(buildNarrationSegments(payload).length, 6);
  assert.equal(buildNarrationSegments(payload).at(-1), '');
  assert.deepEqual(SCENE_DURATIONS, [4, 6, 6, 6, 6, 4]);
  assert.deepEqual(SCENE_STARTS, [0, 4, 10, 16, 22, 28]);
  payload.editorial.voiceoverSegmentsKo[5] = '승인되지 않은 CTA';
  assert.throws(() => buildNarrationSegments(payload), /무음/);
  payload.editorial.voiceoverSegmentsKo[5] = '';
  payload.editorial.voiceoverKo += ' 추가 원고';
  assert.throws(() => buildNarrationSegments(payload), /승인된/);
  delete payload.editorial.voiceoverSegmentsKo;
  assert.throws(() => buildNarrationSegments(payload), /6개/);
});

test('voice duration must fit each scene, not only the 30-second total', () => {
  assert.equal(assertSceneTtsDurations([3.75, 5.75, 5.75, 5.75, 5.75]).at(-1).start_seconds, 22);
  assert.throws(() => assertSceneTtsDurations([3.76, 1, 1, 1, 1]), /장면 1/);
  assert.throws(() => assertSceneTtsDurations([1, 5.76, 1, 1, 1]), /장면 2/);
  assert.throws(() => assertSceneTtsDurations([1, 1, 1, 1, 0]), /확인할 수/);
});

test('market timestamps are compact KST labels, never appended to numeric values', () => {
  assert.equal(metricTimestamp('2026-09-01T09:05:00Z'), '09.01 18:05 KST');
  assert.throws(() => metricTimestamp('미확보'), /기준 시각/);
});

test('wrapping retains every approved character and refuses oversized copy', () => {
  const ctx = createCanvas(1080, 1920).getContext('2d');
  ctx.font = '40px sans-serif';
  const source = '원문 출처와 기준 날짜를 먼저 확인하고 위험과 불확실성을 구분하세요.';
  assert.equal(wrapText(ctx, source, 100).join('').replace(/\s/g, ''), source.replace(/\s/g, ''));
  assert.throws(() => fitText(ctx, '확인'.repeat(300), { maxLines: 1 }), /장면을 넘습니다/);
});

test('reviewed official assets are pinned rather than legacy misnamed mascots', async () => {
  for (const [name, digest] of [
    ['coineasy-logo-2026.svg', '356d39a19ac5a52d345674d7c301e88365baf958d96773d0160a558682dfd469'],
    ['07_daily_brief.png', null],
  ]) {
    const brandDir = process.env.COINEASY_BRAND_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../coineasy_brand');
    const bytes = await readFile(path.join(brandDir, 'assets', 'brand', name));
    if (digest) assert.equal(createHash('sha256').update(bytes).digest('hex'), digest);
    else assert.ok(bytes.length > 10000);
  }
});

test('native renderer draws six full-size private scenes with bundled fonts', async () => {
  const fixture = rendererSmokeFixture();
  fixture.assets = await loadBrandAssets();
  assert.ok(fixture.assets.logos.BTC, 'BTC official logo is loaded for ticker scenes');
  assert.deepEqual(mentionedTickers('비트코인 $BTC 확인'), ['BTC']);
  assert.equal(
    englishSubtitle(fixture.editorial, 0, fixture.editorial.headline),
    fixture.editorial.subtitlesEn[0],
  );
  assert.equal(englishSubtitle({ headline: '비트코인 확인' }, 0, '비트코인 확인'), '');
  for (const start of SCENE_STARTS) {
    const canvas = renderFrame(fixture, start + 1);
    assert.equal(canvas.width, 1080);
    assert.equal(canvas.height, 1920);
    assert.ok((await canvas.encode('png')).length > 20000);
  }
});

function boxesIntersect(a, b) {
  if (!a || !b) return false;
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function episodeFixture({ long = false, market = true } = {}) {
  const fixture = rendererSmokeFixture();
  fixture.editorial.voiceoverSegmentsKo = [
    '숫자 하나로 판단해도 될까요?',
    '이 영상은 디자인을 확인하는 비공개 샘플입니다.',
    '확인된 사실과 해석은 나누어 읽어야 합니다.',
    '화면의 시장 지표는 테스트용 가상 수치입니다.',
    '오늘은 원문의 날짜와 적용 대상을 확인하세요.',
    '',
  ];
  fixture.editorial.voiceoverKo = fixture.editorial.voiceoverSegmentsKo.filter(Boolean).join(' ');
  if (long) {
    fixture.editorial.headline = '원화 스테이블코인 발행 요건과 이용자 보호 기준을 지금 확인해야 하는 이유';
    fixture.editorial.fact = '발행 주체의 요건과 준비자산, 이용자 자산 분리 기준이 이번 확인의 핵심입니다.';
    fixture.editorial.verdict = '방향은 공개됐지만 세부 시행 요건과 적용 시점은 아직 확정되지 않았습니다.';
    fixture.editorial.marketContext = '비트코인 가격과 김치프리미엄, 공포탐욕 지수를 같은 기준 시각으로 함께 봅니다.';
    fixture.editorial.action = '법안 원문과 시행일, 적용 대상을 확인한 뒤에 판단하세요.';
    fixture.editorial.sourceCta = '공식 출처와 CoinEasy Telegram에서 원문과 기준일을 다시 확인하세요.';
  }
  if (!market) fixture.youtube.metrics = [];
  return fixture;
}

test('editorial layout boxes keep mascot, cards and subtitles from intersecting', async () => {
  const assets = await loadBrandAssets();
  for (const fixture of [episodeFixture(), episodeFixture({ long: true }), episodeFixture({ market: false })]) {
    fixture.assets = assets;
    const ctx = createCanvas(1080, 1920).getContext('2d');
    for (let sceneIndex = 0; sceneIndex < 6; sceneIndex += 1) {
      const layout = measureSceneLayout(ctx, fixture, sceneIndex);
      assert.equal(boxesIntersect(layout.mascot, layout.card), false, `scene ${sceneIndex + 1} mascot overlaps card`);
      assert.equal(boxesIntersect(layout.mascot, layout.subtitle), false, `scene ${sceneIndex + 1} mascot overlaps subtitle`);
      assert.equal(boxesIntersect(layout.card, layout.subtitle), false, `scene ${sceneIndex + 1} card overlaps subtitle`);
      assert.ok(layout.mascot.y + layout.mascot.h <= layout.card.y, `scene ${sceneIndex + 1} mascot enters the card band`);
      renderFrame(fixture, [1, 5, 11, 17, 23, 29][sceneIndex]);
    }
  }
});
