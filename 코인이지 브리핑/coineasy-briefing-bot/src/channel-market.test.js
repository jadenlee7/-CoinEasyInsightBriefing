import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { briefingChannelMuted } from './channel-market.js';

test('기본은 꺼짐: 지금처럼 공지방에 발송', () => {
  for (const v of [undefined, '', 'false', '0', 'off', '아무거나']) {
    assert.equal(briefingChannelMuted({ CHANNEL_MARKET_FOUR: v }), false);
  }
});

test('켜면 텔레그램만 쉰다', () => {
  for (const v of ['true', ' TRUE ', '1', 'on']) {
    assert.equal(briefingChannelMuted({ CHANNEL_MARKET_FOUR: v }), true);
  }
});

test('사진과 텍스트 대체 발송이 모두 스위치 뒤에 있고 Typefully 는 영향이 없다', () => {
  const src = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
  const step3 = src.slice(src.indexOf('Step 3: 배너 이미지 +'), src.indexOf('Step 4: Typefully 소셜'));
  const step4 = src.slice(src.indexOf('Step 4: Typefully 소셜'), src.indexOf('YouTube Shorts pipeline'));
  assert.ok(step3.indexOf('} else if (channelMuted)') < step3.indexOf('sendTelegramPhoto('));
  assert.match(step3, /!posted && !channelMuted && !DIGEST_V2_DRYRUN/);
  assert.doesNotMatch(step4, /channelMuted/);
});
