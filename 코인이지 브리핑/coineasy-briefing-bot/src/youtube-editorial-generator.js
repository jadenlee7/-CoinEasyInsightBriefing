import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import * as CFG from './youtube-shorts-config.js';
import { fmtUsdKo } from './brand-card.js';
import { loadLegacyBrandAssets, renderLegacyFrame } from './youtube-editorial-legacy.js';
import {
  assertTtsDuration, assertSceneTtsDurations, buildNarrationSegments,
  sceneForTime, SCENE_DURATIONS, SCENE_STARTS,
} from './youtube-editorial-copy.js';

// Resolve from the module, not the shell cwd. Docker sets the explicit brand root.
const BRAND_DIR = process.env.COINEASY_BRAND_DIR
  || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../coineasy_brand');
const BRAND_ASSET_DIR = path.join(BRAND_DIR, 'assets', 'brand');
const BRAND_FONT_DIR = path.join(BRAND_DIR, 'assets', 'fonts');
const COIN_ASSET_DIR = path.join(BRAND_DIR, 'assets', 'coins');
const LABELS = ['오늘의 질문', '확인된 사실', '사실과 해석', '시장 맥락', '오늘의 행동', '출처 · 더 알아보기'];
const WEIGHTS = ['Regular', 'Medium', 'Bold', 'ExtraBold'];
const V2 = {
  bg: '#FFF8EF',
  ink: '#1A1714',
  muted: '#6B645B',
  line: '#EADCCB',
  orange: '#FF6A00',
  orangeInk: '#A84300',
  card: '#FFFFFF',
  pill: '#FFEEDD',
  pillLine: '#F5CBA4',
};
const TICKER_ALIASES = Object.freeze({
  BTC: ['BTC', '$BTC', '비트코인', 'Bitcoin', 'bitcoin'],
  ETH: ['ETH', '$ETH', '이더리움', 'Ethereum'],
  SOL: ['SOL', '$SOL', '솔라나', 'Solana'],
  XRP: ['XRP', '$XRP', '엑스알피'],
  SUI: ['SUI', '$SUI', '수이'],
});
let fontsRegistered = false;

function ensureFonts() {
  if (fontsRegistered) return;
  for (const weight of WEIGHTS) {
    const fontPath = path.join(BRAND_FONT_DIR, `Pretendard-${weight}.otf`);
    if (!fs.existsSync(fontPath) || !GlobalFonts.registerFromPath(fontPath, `Pretendard ${weight}`)) {
      throw new Error(`필수 Pretendard 폰트를 등록할 수 없습니다: ${weight}`);
    }
  }
  fontsRegistered = true;
}

async function loadCoinLogo(symbol) {
  const file = path.join(COIN_ASSET_DIR, `${String(symbol || '').toLowerCase()}.png`);
  if (!fs.existsSync(file)) return null;
  return loadImage(file);
}

async function loadBrandAssets() {
  const tickers = Object.keys(TICKER_ALIASES);
  const personaFiles = {
    daily: '07_daily_brief.png',
    detective: '01_nansen_smart_money.png',
    macro: '08_macro_explainer.png',
    rally: '12_narrative_tv.png',
  };
  const [wordmark, ...rest] = await Promise.all([
    loadImage(path.join(BRAND_ASSET_DIR, 'coineasy-logo-2026.svg')),
    ...Object.values(personaFiles).map((file) => loadImage(path.join(BRAND_ASSET_DIR, file))),
    ...tickers.map((ticker) => loadCoinLogo(ticker)),
  ]);
  const personaKeys = Object.keys(personaFiles);
  const easyboys = {};
  personaKeys.forEach((key, index) => { easyboys[key] = rest[index]; });
  const logos = {};
  tickers.forEach((ticker, index) => {
    const image = rest[personaKeys.length + index];
    if (image) logos[ticker] = image;
  });
  return { wordmark, easyboy: easyboys.daily, easyboys, logos };
}

function mentionedTickers(text) {
  const source = String(text || '');
  return Object.keys(TICKER_ALIASES).filter((ticker) => (
    TICKER_ALIASES[ticker].some((alias) => source.includes(alias))
  ));
}

function englishSubtitle(editorial, sceneIndex, korean) {
  const provided = editorial?.subtitlesEn;
  if (Array.isArray(provided) && typeof provided[sceneIndex] === 'string' && provided[sceneIndex].trim()) {
    return provided[sceneIndex].trim();
  }
  // Production handoffs currently carry Korean scene text only. Do not invent
  // an English line when no reviewed translation is present.
  void korean;
  return '';
}

function formatTickerMentions(text) {
  let out = String(text || '');
  for (const ticker of Object.keys(TICKER_ALIASES)) {
    const aliases = TICKER_ALIASES[ticker].filter((alias) => alias !== `$${ticker}` && alias !== ticker);
    for (const alias of aliases) out = out.replaceAll(alias, `$${ticker}`);
    out = out.replace(new RegExp(`(?<!\\$)\\b${ticker}\\b`, 'g'), `$${ticker}`);
  }
  return out.replace(/[—–]/g, ' · ').replace(/#\S+/g, '').replace(/\s+/g, ' ').trim();
}

function scenePersona(sceneIndex) {
  return ['daily', 'detective', 'macro', 'daily', 'macro', 'daily'][sceneIndex] || 'daily';
}

function compact(value) { return String(value ?? '').replace(/\s+/g, ' ').trim(); }

function displayMetricValue(metric) {
  const raw = compact(metric?.value);
  if (metric?.label === 'BTC' || /^\$[\d,.]+$/.test(raw)) {
    const amount = Number(raw.replace(/[^0-9.]/g, ''));
    if (Number.isFinite(amount)) return fmtUsdKo(amount);
  }
  return raw;
}
function font(ctx, size, weight) { ctx.font = `${size}px "Pretendard ${weight}"`; }
function line(ctx, x, y, width, color = '#DFCFC5', height = 2) {
  ctx.fillStyle = color; ctx.fillRect(x, y, width, height);
}

function drawText(ctx, value, x, y, size = 42, weight = 'Bold', color = V2.ink, maxWidth = 1010 - x) {
  ensureFonts();
  const text = compact(value);
  font(ctx, size, weight);
  if (ctx.measureText(text).width > maxWidth) throw new Error(`쇼츠 텍스트가 안전 영역을 넘습니다: ${text}`);
  ctx.fillStyle = color; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.fillText(text, x, y);
}

function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function fillCard(ctx, x, y, w, h, r = 28) {
  ctx.save();
  roundRect(ctx, x, y, w, h, r);
  ctx.fillStyle = V2.card;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = V2.line;
  ctx.stroke();
  ctx.restore();
}

// Full text is retained. Never silently truncate an approved fact or disclaimer.
function wrapText(ctx, value, maxWidth) {
  ensureFonts();
  const source = compact(value);
  const lines = [];
  let current = '';
  for (const word of source.split(' ')) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) { current = candidate; continue; }
    if (current) { lines.push(current); current = ''; }
    for (const character of word) {
      if (ctx.measureText(current + character).width > maxWidth) {
        if (!current) throw new Error('글자 하나가 쇼츠 안전 영역보다 큽니다.');
        lines.push(current); current = '';
      }
      current += character;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function fitText(ctx, value, { size = 94, minSize = 46, maxWidth = 936, maxLines = 5 } = {}) {
  for (let currentSize = size; currentSize >= minSize; currentSize -= 2) {
    font(ctx, currentSize, 'ExtraBold');
    const lines = wrapText(ctx, value, maxWidth);
    if (lines.length <= maxLines) return { lines, size: currentSize };
  }
  throw new Error(`승인 원고를 줄여야 합니다. 텍스트가 장면을 넘습니다: ${compact(value)}`);
}

function drawBlock(ctx, value, x, y, options = {}) {
  const fitted = fitText(ctx, value, options);
  fitted.lines.forEach((text, index) => drawText(
    ctx, text, x, y + index * fitted.size * 1.26, fitted.size, 'ExtraBold', options.color || CFG.COLORS.ink,
  ));
  return y + fitted.lines.length * fitted.size * 1.26;
}

function drawMascot(ctx, assets, x, y, width, persona = 'daily') {
  const image = assets?.easyboys?.[persona] || assets.easyboy;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(image, x, y, width, width * image.height / image.width);
}

function drawTickerLogo(ctx, assets, ticker, x, y, size = 36) {
  const logo = assets?.logos?.[ticker];
  if (!logo) return 0;
  ctx.drawImage(logo, x, y, size, size);
  return size + 10;
}

function measureBilingualCard(ctx, ko, en, w) {
  const padX = 32;
  const koText = formatTickerMentions(ko);
  const tickers = mentionedTickers(koText);
  const logoPad = tickers.length === 1 ? 42 : 0;
  const maxWidth = w - padX * 2 - logoPad;
  font(ctx, 36, 'ExtraBold');
  const koLines = wrapText(ctx, koText, maxWidth).slice(0, 3);
  font(ctx, 26, 'Medium');
  const enText = compact(en);
  const enLines = enText ? wrapText(ctx, enText, w - padX * 2).slice(0, 2) : [];
  const h = 28 + koLines.length * 46 + (enLines.length ? 12 + enLines.length * 34 : 0) + 22;
  return { koText, tickers, logoPad, maxWidth, koLines, enLines, h, top: 1368 - h };
}

function drawBilingualCard(ctx, payload, ko, en, x, w) {
  const layout = measureBilingualCard(ctx, ko, en, w);
  fillCard(ctx, x, layout.top, w, layout.h, 28);
  let textX = x + 32;
  if (layout.logoPad) {
    drawTickerLogo(ctx, payload.assets, layout.tickers[0], textX, layout.top + 28, 32);
    textX += layout.logoPad;
  }
  let cursor = layout.top + 54;
  layout.koLines.forEach((text) => {
    drawText(ctx, text, textX, cursor, 36, 'ExtraBold', V2.ink, layout.maxWidth);
    cursor += 46;
  });
  if (layout.enLines.length) {
    cursor += 8;
    layout.enLines.forEach((text) => {
      drawText(ctx, text, x + 32, cursor, 26, 'Medium', V2.muted, w - 64);
      cursor += 34;
    });
  }
  return layout;
}

function metricTimestamp(asOf) {
  const date = new Date(asOf);
  if (!Number.isFinite(date.getTime())) throw new Error('시장 지표의 기준 시각이 없습니다.');
  const kst = new Date(date.getTime() + 9 * 60 * 60 * 1000).toISOString();
  return `${kst.slice(5, 10).replace('-', '.')} ${kst.slice(11, 16)} KST`;
}

function sceneKorean(editorial, sceneIndex) {
  return [
    editorial.headline,
    editorial.fact,
    editorial.verdict || editorial.context,
    editorial.marketContext,
    editorial.action,
    editorial.sourceCta,
  ][sceneIndex];
}

function sourceHosts(payload) {
  const label = payload.editorial?.sourceLabel;
  const urls = payload.editorial?.sourceUrls;
  const hosts = [];
  if (Array.isArray(urls)) {
    for (const url of urls) {
      try {
        const host = new URL(url).hostname.replace(/^www\./, '');
        if (host && host !== label && !hosts.includes(host)) hosts.push(host);
      } catch (_) { /* keep the reviewed source label only */ }
    }
  }
  return hosts.slice(0, 2);
}

function drawMascotInCard(ctx, payload, persona, x, y, w, h, width = 210) {
  const image = payload.assets?.easyboys?.[persona] || payload.assets.easyboy;
  const mascotH = width * image.height / image.width;
  drawMascot(ctx, payload.assets, x + w - width - 28, y + h - mascotH - 20, width, persona);
}

const MASCOT_SLOT = Object.freeze({ x: 792, y: 146, w: 216 });
const PUBLISHER_NAMES = Object.freeze({
  'fsc.go.kr': '금융위원회',
  'fss.or.kr': '금융감독원',
  'bok.or.kr': '한국은행',
  'moef.go.kr': '기획재정부',
});

function publisherName(payload) {
  const label = compact(payload.editorial?.sourceLabel);
  return PUBLISHER_NAMES[label] || label;
}

function narrationText(payload, sceneIndex) {
  const segments = payload.editorial?.voiceoverSegmentsKo;
  if (!Array.isArray(segments) || typeof segments[sceneIndex] !== 'string') return '';
  return compact(segments[sceneIndex]);
}

function subtitleCopy(payload, sceneIndex) {
  const sceneText = compact(sceneKorean(payload.editorial, sceneIndex));
  const narration = narrationText(payload, sceneIndex);
  const ko = narration && narration !== sceneText ? narration : '';
  const en = ko ? englishSubtitle(payload.editorial, sceneIndex, ko) : '';
  return { ko, en };
}

function mascotBox(payload, persona) {
  const image = payload.assets?.easyboys?.[persona] || payload.assets?.easyboy;
  const h = image ? MASCOT_SLOT.w * image.height / image.width : 0;
  return { x: MASCOT_SLOT.x, y: MASCOT_SLOT.y, w: MASCOT_SLOT.w, h };
}

function textCardHeight(ctx, text, maxWidth) {
  const fitted = fitText(ctx, formatTickerMentions(text), { size: 52, minSize: 32, maxWidth, maxLines: 6 });
  return { fitted, h: 56 + fitted.lines.length * fitted.size * 1.28 + 36 };
}

function marketCardHeight(ctx, payload, metrics) {
  const context = compact(payload.editorial?.marketContext);
  let h = 40;
  if (context) {
    const fitted = fitText(ctx, formatTickerMentions(context), { size: 34, minSize: 26, maxWidth: 860, maxLines: 3 });
    h += fitted.lines.length * fitted.size * 1.28 + 18;
  }
  h += 168;
  h += 132;
  const stamps = [...new Set(metrics.map((metric) => metricTimestamp(metric.as_of)))];
  h += 28 + stamps.length * 32;
  return h;
}

function measureSceneLayout(ctx, payload, sceneIndex) {
  ensureFonts();
  const persona = scenePersona(sceneIndex);
  const mascot = mascotBox(payload, persona);
  const headingBottom = 214;
  const bandTop = Math.max(headingBottom, mascot.y + mascot.h) + 24;
  const sub = subtitleCopy(payload, sceneIndex);
  const subtitle = sub.ko ? measureBilingualCard(ctx, sub.ko, sub.en, 960) : null;
  const bandBottom = subtitle ? subtitle.top - 24 : 1348;
  const metrics = payload.youtube?.metrics;
  const hasMetrics = Array.isArray(metrics) && metrics.length === 3;
  const market = sceneIndex === 3 && hasMetrics;
  const cardH = market
    ? marketCardHeight(ctx, payload, metrics)
    : textCardHeight(ctx, sceneKorean(payload.editorial, sceneIndex), 860).h + (sceneIndex === 5 ? 92 : 0);
  const available = Math.max(cardH, bandBottom - bandTop);
  const cardY = bandTop + Math.max(0, (available - cardH) / 2);
  if (cardY + cardH > bandBottom + 1) throw new Error('쇼츠 카드가 자막 안전 영역을 넘습니다.');
  return {
    persona,
    mascot,
    heading: { x: 60, y: 150, w: 700, h: 64 },
    card: { x: 60, y: cardY, w: 960, h: cardH },
    subtitle: subtitle ? { x: 60, y: subtitle.top, w: 960, h: subtitle.h } : null,
    market,
  };
}

function drawTextCard(ctx, payload, sceneIndex, card) {
  fillCard(ctx, card.x, card.y, card.w, card.h, 32);
  const { fitted } = textCardHeight(ctx, sceneKorean(payload.editorial, sceneIndex), 860);
  let cursor = card.y + 56 + fitted.size;
  fitted.lines.forEach((lineText) => {
    drawText(ctx, lineText, card.x + 40, cursor, fitted.size, 'ExtraBold', V2.ink, 860);
    cursor += fitted.size * 1.28;
  });
  if (sceneIndex === 5) {
    drawText(ctx, 'Telegram', card.x + 40, card.y + card.h - 78, 26, 'Bold', V2.orangeInk, 400);
    drawText(ctx, '@coineasy_official', card.x + 40, card.y + card.h - 32, 36, 'ExtraBold', V2.ink, 700);
  }
}

function drawMarketSceneCard(ctx, payload, metrics, card) {
  fillCard(ctx, card.x, card.y, card.w, card.h, 32);
  const left = card.x + 40;
  let cursor = card.y + 36;
  const context = compact(payload.editorial?.marketContext);
  if (context) {
    const fitted = fitText(ctx, formatTickerMentions(context), { size: 34, minSize: 26, maxWidth: 860, maxLines: 3 });
    fitted.lines.forEach((lineText) => {
      cursor += fitted.size;
      drawText(ctx, lineText, left, cursor, fitted.size, 'Bold', V2.ink, 880);
      cursor += fitted.size * 0.28;
    });
    cursor += 16;
  }
  const logoPad = drawTickerLogo(ctx, payload.assets, 'BTC', left, cursor, 48);
  drawText(ctx, '$BTC', left + logoPad, cursor + 36, 30, 'Bold', V2.ink, 240);
  cursor += 108;
  drawText(ctx, displayMetricValue(metrics[0]), left + logoPad, cursor, 64, 'ExtraBold', V2.orange, 860 - logoPad);
  cursor += 36;
  line(ctx, left, cursor, card.w - 80, V2.line, 2);
  cursor += 52;
  const colW = 420;
  metrics.slice(1, 3).forEach((metric, index) => {
    const x = left + index * colW;
    drawText(ctx, metric.label, x, cursor, 28, 'Bold', V2.ink, 380);
    drawText(ctx, metric.value, x, cursor + 48, 40, 'ExtraBold', V2.orange, 380);
  });
  cursor += 84;
  const stamps = [...new Set(metrics.map((metric) => metricTimestamp(metric.as_of)))];
  stamps.forEach((stamp) => {
    drawText(ctx, `기준 ${stamp}`, left, cursor, 24, 'Medium', V2.muted, 860);
    cursor += 32;
  });
}

function drawScene(ctx, payload, sceneIndex) {
  const layout = measureSceneLayout(ctx, payload, sceneIndex);
  drawText(ctx, LABELS[sceneIndex], 60, 196, 32, 'Bold', V2.orangeInk, 680);
  if (sceneIndex === 0 && payload.editorialDate) {
    drawText(ctx, String(payload.editorialDate).replaceAll('-', '.'), 60, 236, 26, 'Medium', V2.muted, 680);
  }
  drawMascot(ctx, payload.assets, layout.mascot.x, layout.mascot.y, layout.mascot.w, layout.persona);
  if (layout.market) drawMarketSceneCard(ctx, payload, payload.youtube.metrics, layout.card);
  else drawTextCard(ctx, payload, sceneIndex, layout.card);
  const sub = subtitleCopy(payload, sceneIndex);
  if (sub.ko) drawBilingualCard(ctx, payload, sub.ko, sub.en, 60, 960);
  return layout;
}

function renderV2Frame(payload, seconds) {
  ensureFonts();
  const canvas = createCanvas(CFG.VIDEO_WIDTH, CFG.VIDEO_HEIGHT);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = V2.bg; ctx.fillRect(0, 0, 1080, 1920);
  ctx.fillStyle = V2.orange; ctx.fillRect(0, 0, 1080, 10);
  ctx.imageSmoothingEnabled = true;
  const logoH = 46;
  const logoW = logoH * payload.assets.wordmark.width / payload.assets.wordmark.height;
  ctx.drawImage(payload.assets.wordmark, 60, 48, logoW, logoH);
  const pill = '코인이지 리서치';
  font(ctx, 22, 'Bold');
  const pillW = ctx.measureText(pill).width + 52;
  roundRect(ctx, 1080 - 60 - pillW, 50, pillW, 42, 21);
  ctx.fillStyle = V2.pill; ctx.fill();
  ctx.lineWidth = 1.5; ctx.strokeStyle = V2.pillLine; ctx.stroke();
  ctx.fillStyle = V2.orange; ctx.beginPath(); ctx.arc(1080 - 60 - pillW + 20, 71, 5, 0, Math.PI * 2); ctx.fill();
  drawText(ctx, pill, 1080 - 60 - pillW + 34, 78, 22, 'Bold', V2.orangeInk, pillW - 40);
  const sceneIndex = sceneForTime(seconds);
  const sceneSeconds = seconds - SCENE_STARTS[sceneIndex];
  if (payload.privatePreview) drawText(ctx, '검토용 미리보기', 60, 128, 22, 'Medium', V2.muted);
  const fade = Math.min(1, Math.max(0, sceneSeconds / 0.3));
  ctx.save(); ctx.globalAlpha = fade; ctx.translate(0, (1 - fade) * 24);
  drawScene(ctx, payload, sceneIndex); ctx.restore();
  line(ctx, 60, 1392, 960, V2.line, 2);
  const sourceLine = payload.privatePreview
    ? '비공개 렌더 검증용 · 가상 지표 · 공개 게시 금지'
    : `${publisherName(payload) ? `출처 ${publisherName(payload)} · ` : ''}공식 출처·기준일은 설명란에서 확인하세요.`;
  drawText(ctx, sourceLine, 60, 1428, 22, 'Medium', V2.muted, 780);
  drawText(ctx, '투자 조언 아님 · Not financial advice', 60, 1458, 22, 'Medium', V2.muted, 700);
  drawText(ctx, 'coineasy.xyz', 860, 1458, 22, 'Bold', V2.muted, 160);
  for (let index = 0; index < 6; index += 1) {
    line(ctx, 60 + index * 162, 1478, 146, '#EADCCB', 6);
    if (index < sceneIndex) line(ctx, 60 + index * 162, 1478, 146, V2.orange, 6);
    else if (index === sceneIndex) line(ctx, 60 + index * 162, 1478, 146 * Math.min(1, sceneSeconds / SCENE_DURATIONS[index]), V2.orange, 6);
  }
  return canvas;
}

function renderFrame(payload, seconds) {
  if (payload?.useLegacyRenderer) return renderLegacyFrame(payload, seconds);
  try {
    return renderV2Frame(payload, seconds);
  } catch (error) {
    if (!payload?.legacyAssets) throw error;
    console.warn(`브랜드 v2 쇼츠 렌더 실패 — 이전 렌더러로 폴백: ${error.message}`);
    return renderLegacyFrame({ ...payload, assets: payload.legacyAssets }, seconds);
  }
}

function run(executable, args, timeout = 60000) {
  return new Promise((resolve, reject) => {
    const proc = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    const timer = setTimeout(() => { proc.kill('SIGTERM'); reject(new Error(`${path.basename(executable)} timeout`)); }, timeout);
    proc.stdout.on('data', (chunk) => { stdout += chunk; });
    proc.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-8000); });
    proc.on('error', (error) => { clearTimeout(timer); reject(error); });
    proc.on('close', (code) => { clearTimeout(timer); code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${path.basename(executable)} exited ${code}: ${stderr}`)); });
  });
}

function probeDuration(file, ffmpegPath = 'ffmpeg') {
  let metadata = '';
  try { execFileSync(ffmpegPath, ['-hide_banner', '-i', file], { stdio: 'pipe', timeout: 15000 }); }
  catch (error) { metadata = String(error.stderr || ''); }
  const match = metadata.match(/Duration: (\d+):(\d+):(\d+\.\d+)/);
  if (!match) throw new Error(`미디어 길이를 검증할 수 없습니다: ${path.basename(file)}`);
  return { duration: Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]), metadata };
}

async function probeAudioDuration(audioPath, ffmpegPath = 'ffmpeg') {
  return assertTtsDuration(probeDuration(audioPath, ffmpegPath).duration);
}

async function generateTTS(payload, workDir, { ttsExecutable = 'edge-tts', ffmpegPath = 'ffmpeg' }) {
  const segments = buildNarrationSegments(payload);
  const audioFiles = []; const durations = [];
  for (let index = 0; index < 5; index += 1) {
    const audioPath = path.join(workDir, `speech-${index + 1}.mp3`);
    await run(ttsExecutable, ['--voice', CFG.TTS_VOICE, '--rate', CFG.TTS_RATE, '--volume', CFG.TTS_VOLUME, '--text', segments[index], '--write-media', audioPath]);
    audioFiles.push(audioPath); durations.push(await probeAudioDuration(audioPath, ffmpegPath));
  }
  const speech = assertSceneTtsDurations(durations);
  const audioPath = path.join(workDir, 'narration-timed.wav');
  const args = ['-y', '-hide_banner'];
  audioFiles.forEach((file) => args.push('-i', file));
  args.push('-filter_complex', speech.map((_, index) => `[${index}:a]aresample=48000,apad,atrim=duration=${SCENE_DURATIONS[index]},asetpts=PTS-STARTPTS[a${index}]`).join(';') + ';[a0][a1][a2][a3][a4]concat=n=5:v=0:a=1[a]', '-map', '[a]', '-c:a', 'pcm_s16le', audioPath);
  await run(ffmpegPath, args);
  return { audioPath, speech };
}

async function composeVideo(payload, audioPath, workDir, ffmpegPath) {
  const outputPath = path.join(workDir, 'coineasy-editorial.mp4');
  const proc = spawn(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'warning', '-f', 'image2pipe', '-vcodec', 'png', '-framerate', String(CFG.FRAME_RATE), '-i', 'pipe:0', '-i', audioPath, '-map', '0:v:0', '-map', '1:a:0', '-t', String(CFG.DURATION_SECONDS), '-c:v', CFG.VIDEO_CODEC, '-preset', CFG.PRESET, '-crf', String(CFG.CRF), '-pix_fmt', CFG.PIXEL_FORMAT, '-c:a', CFG.AUDIO_CODEC, '-b:a', CFG.AUDIO_BITRATE, '-af', 'apad', '-movflags', '+faststart', outputPath], { stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = ''; let processError;
  proc.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-8000); });
  const timer = setTimeout(() => { proc.kill('SIGTERM'); }, 180000);
  const finished = new Promise((resolve, reject) => {
    proc.on('error', (error) => { processError = error; reject(error); });
    proc.on('close', (code) => code === 0 ? resolve() : reject(processError || new Error(`ffmpeg exited ${code}: ${stderr}`)));
  });
  // Attach immediately so an early ffmpeg failure never becomes an unhandled rejection.
  finished.catch(() => {});
  proc.stdin.on('error', (error) => { processError = error; });
  try {
    for (let index = 0; index < CFG.DURATION_SECONDS * CFG.FRAME_RATE; index += 1) {
      if (processError || proc.exitCode !== null) throw processError || new Error('ffmpeg closed before all frames');
      const png = await renderFrame(payload, index / CFG.FRAME_RATE).encode('png');
      if (!proc.stdin.write(png)) await once(proc.stdin, 'drain');
    }
    proc.stdin.end(); await finished;
  } catch (error) { proc.kill('SIGTERM'); await finished.catch(() => {}); throw error; }
  finally { clearTimeout(timer); }
  const probed = probeDuration(outputPath, ffmpegPath);
  if (Math.abs(probed.duration - CFG.DURATION_SECONDS) > 0.05 || !/1080x1920/.test(probed.metadata)) {
    throw new Error('최종 영상의 1080×1920 / 32초 계약이 일치하지 않습니다.');
  }
  await run(ffmpegPath, ['-v', 'error', '-xerror', '-err_detect', 'explode', '-i', outputPath, '-f', 'null', '-'], 60000);
  return outputPath;
}

async function generateEditorialShort(payload, options = {}) {
  if (payload?.publishable === false && options.privatePreview !== true) {
    throw new Error('비공개 검토용 입력은 명시적인 privatePreview 렌더만 허용됩니다.');
  }
  if (!payload?.editorial) throw new Error('기사형 쇼츠 editorial 데이터가 없습니다.');
  if (payload?.youtube?.duration_seconds !== CFG.DURATION_SECONDS) throw new Error(`승인된 영상 길이가 ${CFG.DURATION_SECONDS}초와 다릅니다.`);
  buildNarrationSegments(payload);
  const outputDir = options.outputDir || CFG.OUTPUT_DIR;
  const ffmpegPath = options.ffmpegPath || 'ffmpeg';
  fs.mkdirSync(outputDir, { recursive: true });
  const workDir = fs.mkdtempSync(path.join(outputDir, 'editorial-'));
  fs.writeFileSync(path.join(workDir, '.coineasy-editorial-temp.json'), JSON.stringify({
    schema_version: 1, owner: 'coineasy-editorial-renderer',
  }) + '\n');
  try {
    const renderPayload = {
      ...payload,
      assets: await loadBrandAssets(),
      legacyAssets: await loadLegacyBrandAssets(),
      privatePreview: options.privatePreview === true,
    };
    // Check all six layouts before making TTS requests. A v2 layout failure
    // switches the whole short to the previous renderer.
    try {
      for (let index = 0; index < 6; index += 1) renderV2Frame(renderPayload, SCENE_STARTS[index] + 1);
    } catch (error) {
      console.warn(`브랜드 v2 쇼츠 렌더 실패 — 이전 렌더러로 폴백: ${error.message}`);
      renderPayload.useLegacyRenderer = true;
      renderPayload.assets = renderPayload.legacyAssets;
    }
    for (let index = 0; index < 6; index += 1) {
      fs.writeFileSync(path.join(workDir, `scene-${index + 1}.png`), await renderFrame(renderPayload, SCENE_STARTS[index] + 1).encode('png'));
    }
    const { audioPath, speech } = await generateTTS(renderPayload, workDir, { ...options, ffmpegPath });
    const outputPath = await composeVideo(renderPayload, audioPath, workDir, ffmpegPath);
    fs.writeFileSync(path.join(workDir, 'render-manifest.json'), JSON.stringify({
      kind: options.privatePreview ? 'private_renderer_smoke_only' : 'article_render',
      publication_receipt: false, publishable: options.privatePreview ? false : undefined,
      video_path: outputPath, video_sha256: createHash('sha256').update(fs.readFileSync(outputPath)).digest('hex'),
      dimensions: [1080, 1920], duration_seconds: 32, fps: CFG.FRAME_RATE,
      scene_durations_seconds: SCENE_DURATIONS, speech,
      last_spoken_second: SCENE_STARTS[4] + speech[4].duration_seconds,
      silent_cta_seconds: 4, font: 'Pretendard 1.3.9',
      logo_asset: 'coineasy-logo-2026.svg', easyboy_asset: '07_daily_brief.png',
      source_urls: payload.editorial.sourceUrls,
    }, null, 2) + '\n');
    return outputPath;
  } catch (error) {
    fs.rmSync(workDir, { recursive: true, force: true }); throw error;
  }
}

export { generateEditorialShort, probeAudioDuration, renderFrame, loadBrandAssets, fitText, wrapText, metricTimestamp, englishSubtitle, mentionedTickers, formatTickerMentions, measureSceneLayout };
