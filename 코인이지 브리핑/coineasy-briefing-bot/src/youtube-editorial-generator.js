import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import * as CFG from './youtube-shorts-config.js';
import { fmtUsdKo } from './brand-card.js';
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

function drawMarketCard(ctx, payload, metrics, { x, y, w, h, persona, sourceLabel, mascot = true }) {
  fillCard(ctx, x, y, w, h, 32);
  if (h < 520) {
    const btcPad = drawTickerLogo(ctx, payload.assets, 'BTC', x + 36, y + 28, 48);
    drawText(ctx, '$BTC', x + 36 + btcPad, y + 64, 30, 'Bold', V2.ink, 300);
    drawText(ctx, displayMetricValue(metrics[0]), x + 36, y + 148, 64, 'ExtraBold', V2.orange, w - 84);
    const rowTop = y + 188;
    const rowH = Math.max(72, (h - 220) / 2);
    metrics.slice(1, 3).forEach((metric, index) => {
      const rowY = rowTop + index * rowH;
      line(ctx, x + 36, rowY, w - 72, V2.line, 2);
      drawText(ctx, metric.label, x + 36, rowY + Math.min(56, rowH - 16), 28, 'Bold', V2.ink, 360);
      drawText(ctx, metric.value, x + w - 180, rowY + Math.min(56, rowH - 16), 32, 'ExtraBold', V2.orange, 140);
    });
    return;
  }
  const textW = mascot ? w - 280 : w - 84;
  const btcPad = drawTickerLogo(ctx, payload.assets, 'BTC', x + 36, y + 36, 58);
  drawText(ctx, '$BTC', x + 36 + btcPad, y + 80, 34, 'Bold', V2.ink, 360);
  drawText(ctx, displayMetricValue(metrics[0]), x + 36, y + 188, 88, 'ExtraBold', V2.orange, textW);
  drawText(ctx, `기준 ${metricTimestamp(metrics[0].as_of)}`, x + 36, y + 242, 28, 'Medium', V2.muted, textW);
  const rowTop = y + 286;
  const rowBottom = y + h - 78;
  const rowH = Math.max(120, (rowBottom - rowTop) / 2);
  metrics.slice(1, 3).forEach((metric, index) => {
    const rowY = rowTop + index * rowH;
    line(ctx, x + 36, rowY, w - 72, V2.line, 2);
    drawText(ctx, metric.label, x + 36, rowY + 58, 34, 'Bold', V2.ink, 360);
    const value = displayMetricValue(metric);
    font(ctx, 48, 'ExtraBold');
    const right = x + w - 48 - (mascot && index === 1 ? 220 : 0);
    const valueX = Math.max(x + 400, right - ctx.measureText(value).width);
    drawText(ctx, value, valueX, rowY + 62, 48, 'ExtraBold', V2.orange, right - valueX);
    drawText(ctx, `기준 ${metricTimestamp(metric.as_of)}`, x + 36, rowY + 108, 24, 'Medium', V2.muted, 420);
  });
  if (sourceLabel) drawText(ctx, sourceLabel, x + 36, y + h - 32, 26, 'Bold', V2.muted, 420);
  if (mascot) drawMascotInCard(ctx, payload, persona, x, y, w, h, 210);
}

function drawSourceCard(ctx, payload, { x, y, w, h, persona, metrics = null }) {
  fillCard(ctx, x, y, w, h, 32);
  const hosts = sourceHosts(payload);
  drawText(ctx, '공식 출처', x + 40, y + 78, 28, 'Bold', V2.orangeInk, 520);
  const sourceSize = payload.editorial.sourceLabel.length > 12 ? 42 : 68;
  drawText(ctx, payload.editorial.sourceLabel, x + 40, y + 168, sourceSize, 'ExtraBold', V2.ink, w - 300);
  const date = String(payload.editorialDate || '').replaceAll('-', '.');
  if (date) drawText(ctx, date, x + 40, y + 224, 30, 'Medium', V2.muted, 520);
  hosts.forEach((host, index) => {
    drawText(ctx, host, x + 40, y + 280 + index * 48, 30, 'Bold', V2.ink, w - 300);
  });
  if (Array.isArray(metrics) && metrics.length === 3 && h > 520) {
    const blockTop = y + 360;
    line(ctx, x + 40, blockTop, w - 80, V2.line, 2);
    const logoPad = drawTickerLogo(ctx, payload.assets, 'BTC', x + 40, blockTop + 28, 48);
    drawText(ctx, '$BTC', x + 40 + logoPad, blockTop + 64, 30, 'Bold', V2.ink, 240);
    drawText(ctx, displayMetricValue(metrics[0]), x + 40, blockTop + 148, 64, 'ExtraBold', V2.orange, w - 300);
    const rowTop = blockTop + 188;
    const rowH = Math.max(88, (y + h - 36 - rowTop) / 2);
    metrics.slice(1, 3).forEach((metric, index) => {
      const rowY = rowTop + index * rowH;
      line(ctx, x + 40, rowY, w - 280, V2.line, 2);
      drawText(ctx, metric.label, x + 40, rowY + 52, 30, 'Bold', V2.ink, 360);
      drawText(ctx, metric.value, x + 40, rowY + 104, 40, 'ExtraBold', V2.orange, 360);
    });
  }
  drawMascotInCard(ctx, payload, persona, x, y, w, h, 230);
}

function drawMetricTiles(ctx, payload, metrics, { x, y, w, h, persona }) {
  const gap = 18;
  const tileH = (h - gap * 2) / 3;
  metrics.forEach((metric, index) => {
    const tileY = y + index * (tileH + gap);
    fillCard(ctx, x, tileY, w, tileH, 28);
    const ticker = metric.label === 'BTC' ? 'BTC' : null;
    const mid = tileY + tileH / 2;
    let labelX = x + 36;
    if (ticker) labelX += drawTickerLogo(ctx, payload.assets, ticker, x + 36, mid - 48, 42);
    drawText(ctx, ticker ? '$BTC' : metric.label, labelX, mid - 18, 30, 'Bold', V2.ink, 420);
    drawText(ctx, displayMetricValue(metric), x + 36, mid + 52, 56, 'ExtraBold', V2.orange, w - 280);
    drawText(ctx, `기준 ${metricTimestamp(metric.as_of)}`, x + 36, mid + 96, 22, 'Medium', V2.muted, 420);
  });
  drawMascotInCard(ctx, payload, persona, x, y + h - tileH, w, tileH, 150);
}

function drawScene(ctx, payload, sceneIndex) {
  const e = payload.editorial;
  const ko = sceneKorean(e, sceneIndex);
  const en = englishSubtitle(e, sceneIndex, ko);
  const persona = scenePersona(sceneIndex);
  const metrics = payload.youtube?.metrics;
  const hasMetrics = Array.isArray(metrics) && metrics.length === 3;
  const subtitle = measureBilingualCard(ctx, ko, en, 960);
  const cardBottom = subtitle.top - 24;

  if (sceneIndex === 0) {
    drawBlock(ctx, formatTickerMentions(e.headline), 60, 210, { size: 64, minSize: 40, maxWidth: 680, maxLines: 3 });
    drawText(ctx, String(payload.editorialDate || '').replaceAll('-', '.'), 60, 400, 28, 'Medium', V2.muted, 680);
    drawMascot(ctx, payload.assets, 740, 150, 270, persona);
    if (hasMetrics) {
      drawMarketCard(ctx, payload, metrics, {
        x: 60, y: 440, w: 960, h: Math.max(520, cardBottom - 440), persona, sourceLabel: e.sourceLabel, mascot: false,
      });
    } else {
      fillCard(ctx, 60, 440, 960, Math.max(520, cardBottom - 440), 28);
      drawText(ctx, LABELS[0], 96, 530, 28, 'Bold', V2.orangeInk, 880);
      drawBlock(ctx, formatTickerMentions(e.headline), 96, 620, { size: 48, minSize: 32, maxWidth: 860, maxLines: 4 });
    }
  } else if (sceneIndex === 5) {
    drawText(ctx, LABELS[5], 60, 188, 28, 'Bold', V2.orangeInk);
    const sourceH = 400;
    drawSourceCard(ctx, payload, { x: 60, y: 220, w: 960, h: sourceH, persona, metrics: hasMetrics ? metrics : null });
    // Closing CTA matches the existing YouTube description link.
    drawText(ctx, 'Telegram', 60, 668, 28, 'Bold', V2.orangeInk);
    drawText(ctx, '@coineasy_official', 60, 728, 48, 'ExtraBold');
    if (hasMetrics) {
      drawMarketCard(ctx, payload, metrics, {
        x: 60, y: 760, w: 960, h: Math.max(240, cardBottom - 760), persona, sourceLabel: e.sourceLabel, mascot: false,
      });
    }
  } else {
    drawText(ctx, LABELS[sceneIndex], 60, 188, 28, 'Bold', V2.orangeInk);
    if (!hasMetrics) throw new Error('검증된 시장 지표 3개가 필요합니다.');
    const cardY = 224;
    const cardH = Math.max(640, cardBottom - cardY);
    // The approved sentence stays in the subtitle. Each scene uses the same
    // episode's reviewed source or figures so the card is not a verbatim repeat.
    if (sceneIndex === 1 || sceneIndex === 4) {
      drawSourceCard(ctx, payload, { x: 60, y: cardY, w: 960, h: cardH, persona, metrics });
    } else if (sceneIndex === 2) {
      drawMetricTiles(ctx, payload, metrics, { x: 60, y: cardY, w: 960, h: cardH, persona });
    } else {
      drawMarketCard(ctx, payload, metrics, {
        x: 60, y: cardY, w: 960, h: cardH, persona, sourceLabel: e.sourceLabel,
      });
    }
  }
  drawBilingualCard(ctx, payload, ko, en, 60, 960);
}

function renderFrame(payload, seconds) {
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
  drawText(ctx, payload.privatePreview ? '비공개 렌더 검증용 · 가상 지표 · 공개 게시 금지' : '공식 출처·기준일은 설명란에서 확인하세요.', 60, 1428, 22, 'Medium', V2.muted, 700);
  drawText(ctx, '투자 조언 아님 · Not financial advice', 60, 1458, 22, 'Medium', V2.muted, 700);
  drawText(ctx, 'coineasy.xyz', 860, 1458, 22, 'Bold', V2.muted, 160);
  for (let index = 0; index < 6; index += 1) {
    line(ctx, 60 + index * 162, 1478, 146, '#EADCCB', 6);
    if (index < sceneIndex) line(ctx, 60 + index * 162, 1478, 146, V2.orange, 6);
    else if (index === sceneIndex) line(ctx, 60 + index * 162, 1478, 146 * Math.min(1, sceneSeconds / SCENE_DURATIONS[index]), V2.orange, 6);
  }
  return canvas;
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
    const renderPayload = { ...payload, assets: await loadBrandAssets(), privatePreview: options.privatePreview === true };
    // Check all six layouts before making TTS requests.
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

export { generateEditorialShort, probeAudioDuration, renderFrame, loadBrandAssets, fitText, wrapText, metricTimestamp, englishSubtitle, mentionedTickers, formatTickerMentions };
