// 링크 뒤 한국어 띄어쓰기 (2026-12-04 owner): 'squid.inc에서' 처럼 붙으면 텔레그램/X 자동 링크가 깨진다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spaceAfterLinks, spacePayload } from './link-spacing.js';

test('링크 · 도메인 · 해시태그 뒤에 한 칸', () => {
  assert.equal(spaceAfterLinks('얼리 액세스는 squid.inc에서 신청하세요.'), '얼리 액세스는 squid.inc 에서 신청하세요.');
  assert.equal(spaceAfterLinks('https://madang.fun에서 확인'), 'https://madang.fun 에서 확인');
  assert.equal(spaceAfterLinks('#BinanceBlockchainWeek에서'), '#BinanceBlockchainWeek 에서');
});

test('링크가 아니면 그대로', () => {
  for (const t of ['v1.2에서', 'Node.js에서', 'contact@coineasy.xyz로', 'squid.inc 에서', '<a href="https://squid.inc">squid.inc</a>에서'])
    assert.equal(spaceAfterLinks(t), t);
  assert.equal(spacePayload({ text: 'squid.inc에서', entities: [{}] }).text, 'squid.inc에서');
});

test('텔레그램 · 사진 · Typefully 송신 경로에 적용', () => {
  for (const f of ['telegram.js', 'figma-banner.js', 'typefully-poster.js'])
    assert.match(readFileSync(new URL('./' + f, import.meta.url), 'utf8'), /spaceAfterLinks\(/, f);
});
