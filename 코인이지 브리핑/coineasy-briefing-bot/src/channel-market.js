/**
 * 공지방 시황을 하루 4개로 줄이는 스위치 (coineasydaily 의 channel_market.py 와 같은 이름).
 * CHANNEL_MARKET_FOUR=true 면 08:00·18:00 브리핑은 텔레그램만 쉬고 X·LinkedIn·Threads 는 그대로 나간다.
 * 되돌리기: 변수를 지우거나 false.
 */
export function briefingChannelMuted(env = process.env) {
  return ['1', 'true', 'on', 'yes'].includes(String(env.CHANNEL_MARKET_FOUR || '').trim().toLowerCase());
}
