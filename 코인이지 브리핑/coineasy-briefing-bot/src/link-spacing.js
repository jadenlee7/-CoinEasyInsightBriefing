// Korean text next to links: put a space between a link and a Korean letter glued to it.
// Telegram and X auto-link https urls, bare domains (squid.inc, madang.fun, app.squidrouter.com/kaia) and #hashtags. A Korean particle
// glued to one ('squid.inc에서', 'https://madang.fun에서', '#BinanceBlockchainWeek에서') becomes part of the link and breaks it.
// 2026-12-04 owner (Jaden): always 'squid.inc 에서'. Same rule as coineasy-kr-approval-bot kr_pipeline/linkify.space_after_urls.
// Safe on Telegram HTML: a url inside href="..." is followed by '"', never by Korean, and is left alone.
// Emails, version numbers (v1.2), file names (Node.js) and already spaced text are unchanged. Idempotent.

const KO = '가-힣㄰-㆏';
const NOT_URL = 'ᄀ-ᇿ　-〿㄰-㆏가-힣＀-￯';
const BARE_TLDS = ['com', 'io', 'xyz', 'inc', 'fun', 'org', 'net', 'app', 'gg', 'ai', 'co', 'kr', 'me', 'so', 'id', 'dev', 'fi', 'finance',
  'network', 'exchange', 'money', 'trade', 'tech', 'info', 'link', 'to', 'sh', 'page', 'site', 'world', 'global', 'foundation',
  'capital', 'cc', 'tv', 'build', 'cash', 'markets', 'zone', 'systems', 'pro', 'art', 'club'];
const TLD_ALT = BARE_TLDS.slice().sort((a, b) => b.length - a.length).join('|');

const URL_THEN_KO = new RegExp('(https?:\\/\\/[^\\s)<>\\]"\'' + NOT_URL + ']+?)([.,!?]*)(?=[' + KO + '])', 'gi');
// No lookbehind (old Telegram webviews / Node < 9): the char before the domain is captured in group 1 and put back.
const BARE_DOMAIN_THEN_KO = new RegExp(
  '(^|[^\\w@./:\\-])((?:[A-Za-z0-9](?:[A-Za-z0-9\\-]*[A-Za-z0-9])?\\.)+(?:' + TLD_ALT + ')' +
  '(?:\\/[^\\s)<>\\]"\'' + NOT_URL + ']*)?)(?![A-Za-z0-9\\-])([.,!?]*)(?=[' + KO + '])', 'gi');
const HASHTAG_THEN_KO = new RegExp('(^|[^&\\w/])(#[A-Za-z][A-Za-z0-9_]{0,60})(?=[' + KO + '])', 'g');
const HAS_KO = new RegExp('[' + KO + ']');

export function spaceAfterLinks(text) {
  if (typeof text !== 'string' || !text || !HAS_KO.test(text)) return text;
  let s = text.replace(URL_THEN_KO, (m, url, punct) => url + punct + ' ');
  s = s.replace(BARE_DOMAIN_THEN_KO, (m, pre, dom, punct) => pre + dom + punct + ' ');
  return s.replace(HASHTAG_THEN_KO, (m, pre, tag) => pre + tag + ' ');
}

// Raw Bot API JSON: space 'text' / 'caption' in place (skipped when explicit entities are given) and return it.
export function spacePayload(payload) {
  if (payload && typeof payload === 'object') {
    if (typeof payload.text === 'string' && !payload.entities) payload.text = spaceAfterLinks(payload.text);
    if (typeof payload.caption === 'string' && !payload.caption_entities) payload.caption = spaceAfterLinks(payload.caption);
  }
  return payload;
}
