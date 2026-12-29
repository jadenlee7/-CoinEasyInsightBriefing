import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import * as CFG from './youtube-shorts-config.js';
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
  const [wordmark, easyboy, ...logoImages] = await Promise.all([
    loadImage(path.join(BRAND_ASSET_DIR, 'coineasy-logo-2026.svg')),
    loadImage(path.join(BRAND_ASSET_DIR, '07_daily_brief.png')),
    ...tickers.map((ticker) => loadCoinLogo(ticker)),
  ]);
  const logos = {};
  tickers.forEach((ticker, index) => { if (logoImages[index]) logos[ticker] = logoImages[index]; });
  return { wordmark, easyboy, logos };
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
  const tickers = mentionedTickers(korean);
  const tickerBit = tickers.length ? ` ${tickers.map((t) => `$${t}`).join(', ')}.` : '';
  const fallback = [
    'Read the approved question before treating one number as the whole story.',
    'This is the verified fact from the approved source.',
    'Keep the confirmed fact separate from the interpretation.',
    'These market readings are context, not a trading signal.',
    'Check the source date and who the rule applies to.',
    'Open the original source for the full context.',
  ];
  return `${fallback[sceneIndex] || fallback[5]}${tickerBit}`.trim();
}

function compact(value) { return String(value ?? '').replace(/\s+/g, ' ').trim(); }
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

function drawMascot(ctx, assets, x, y, width) {
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(assets.easyboy, x, y, width, width * assets.easyboy.height / assets.easyboy.width);
}

function drawTickerLogo(ctx, assets, ticker, x, y, size = 36) {
  const logo = assets?.logos?.[ticker];
  if (!logo) return 0;
  ctx.drawImage(logo, x, y, size, size);
  return size + 10;
}

function drawBilingualCard(ctx, ko, en, x, y, w) {
  const padX = 32;
  const maxWidth = w - padX * 2;
  font(ctx, 34, 'ExtraBold');
  const koLines = wrapText(ctx, ko, maxWidth).slice(0, 3);
  font(ctx, 26, 'Medium');
  const enLines = wrapText(ctx, en, maxWidth).slice(0, 3);
  const h = 28 + koLines.length * 44 + 10 + enLines.length * 34 + 24;
  fillCard(ctx, x, y, w, h, 28);
  let cursor = y + 52;
  koLines.forEach((text) => {
    drawText(ctx, text, x + padX, cursor, 34, 'ExtraBold', V2.ink, maxWidth);
    cursor += 44;
  });
  cursor += 6;
  enLines.forEach((text) => {
    drawText(ctx, text, x + padX, cursor, 26, 'Medium', V2.muted, maxWidth);
    cursor += 34;
  });
  return h;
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

function drawScene(ctx, payload, sceneIndex) {
  const e = payload.editorial;
  const ko = sceneKorean(e, sceneIndex);
  const en = englishSubtitle(e, sceneIndex, ko);
  const tickers = mentionedTickers(`${ko} ${e.headline} ${e.fact} ${e.marketContext}`);

  if (sceneIndex === 0) {
    drawBlock(ctx, e.headline, 60, 250, { size: 62, minSize: 40, maxWidth: 700, maxLines: 4 });
    drawText(ctx, String(payload.editorialDate || '').replaceAll('-', '.'), 60, 430, 28, 'Medium', V2.muted, 700);
    drawMascot(ctx, payload.assets, 760, 168, 260);
    fillCard(ctx, 60, 500, 960, 220, 28);
    let logoX = 92;
    tickers.slice(0, 3).forEach((ticker) => {
      logoX += drawTickerLogo(ctx, payload.assets, ticker, logoX, 528, 40);
    });
    drawText(ctx, LABELS[0], 92, 590, 24, 'Bold', V2.orangeInk, 880);
    drawText(ctx, '숫자보다 맥락, 속보보다 확인', 92, 650, 32, 'Medium', V2.muted, 880);
    drawBilingualCard(ctx, ko, en, 60, 760, 960);
  } else if (sceneIndex === 3) {
    drawText(ctx, LABELS[3], 60, 230, 28, 'Bold', V2.orangeInk);
    drawBlock(ctx, e.marketContext, 60, 290, { size: 40, minSize: 28, maxWidth: 960, maxLines: 3 });
    const metrics = payload.youtube?.metrics;
    if (!Array.isArray(metrics) || metrics.length !== 3) throw new Error('검증된 시장 지표 3개가 필요합니다.');
    metrics.forEach((metric, index) => {
      const y = 430 + index * 168;
      fillCard(ctx, 60, y, 960, 148, 28);
      const ticker = metric.label === 'BTC' ? 'BTC' : mentionedTickers(metric.label)[0];
      const logoPad = ticker ? drawTickerLogo(ctx, payload.assets, ticker, 92, y + 36, 44) : 0;
      drawText(ctx, metric.label, 92 + logoPad, y + 68, 32, 'Bold', V2.ink, 420);
      const value = compact(metric.value);
      font(ctx, 40, 'ExtraBold');
      const valueX = Math.max(560, 980 - ctx.measureText(value).width);
      drawText(ctx, value, valueX, y + 70, 40, 'ExtraBold', V2.orange, 980 - valueX);
      drawText(ctx, `기준 ${metricTimestamp(metric.as_of)}`, 92, y + 118, 24, 'Medium', V2.muted, 860);
    });
    drawBilingualCard(ctx, ko, en, 60, 950, 960);
  } else if (sceneIndex === 5) {
    drawText(ctx, LABELS[5], 60, 230, 28, 'Bold', V2.orangeInk);
    fillCard(ctx, 60, 270, 960, 420, 28);
    drawBlock(ctx, e.sourceCta, 92, 360, { size: 44, minSize: 30, maxWidth: 880, maxLines: 5 });
    drawText(ctx, e.sourceLabel, 92, 640, 28, 'Bold', V2.muted, 880);
    // Closing CTA points at the CoinEasy Telegram chat already used in the
    // YouTube description (t.me/coineasy_official), not the announcement channel.
    drawText(ctx, 'Telegram', 60, 760, 28, 'Bold', V2.orangeInk);
    drawText(ctx, '@coineasy_official', 60, 820, 44, 'ExtraBold');
    drawMascot(ctx, payload.assets, 760, 720, 240);
    drawBilingualCard(ctx, ko, en, 60, 1000, 960);
  } else {
    drawText(ctx, LABELS[sceneIndex], 60, 230, 28, 'Bold', V2.orangeInk);
    fillCard(ctx, 60, 270, 960, 360, 28);
    let logoX = 92;
    tickers.slice(0, 3).forEach((ticker) => {
      logoX += drawTickerLogo(ctx, payload.assets, ticker, logoX, 300, 40);
    });
    drawBlock(ctx, ko, 92, tickers.length ? 400 : 360, { size: 46, minSize: 30, maxWidth: 880, maxLines: 6 });
    drawBilingualCard(ctx, ko, en, 60, 670, 960);
  }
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
  if (payload.privatePreview) drawText(ctx, '검토용 미리보기', 60, 140, 22, 'Medium', V2.muted);
  const fade = Math.min(1, Math.max(0, sceneSeconds / 0.3));
  ctx.save(); ctx.globalAlpha = fade; ctx.translate(0, (1 - fade) * 24);
  drawScene(ctx, payload, sceneIndex); ctx.restore();
  line(ctx, 60, 1688, 960, V2.line, 2);
  drawText(ctx, payload.privatePreview ? '비공개 렌더 검증용 · 가상 지표 · 공개 게시 금지' : '공식 출처·기준일은 설명란에서 확인하세요.', 60, 1736, 22, 'Medium', V2.muted, 700);
  drawText(ctx, '투자 조언 아님 · Not financial advice', 60, 1774, 22, 'Medium', V2.muted, 700);
  drawText(ctx, 'coineasy.xyz', 860, 1774, 22, 'Bold', V2.muted, 160);
  for (let index = 0; index < 6; index += 1) {
    line(ctx, 60 + index * 162, 1820, 146, '#EADCCB', 6);
    if (index < sceneIndex) line(ctx, 60 + index * 162, 1820, 146, V2.orange, 6);
    else if (index === sceneIndex) line(ctx, 60 + index * 162, 1820, 146 * Math.min(1, sceneSeconds / SCENE_DURATIONS[index]), V2.orange, 6);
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

export { generateEditorialShort, probeAudioDuration, renderFrame, loadBrandAssets, fitText, wrapText, metricTimestamp, englishSubtitle, mentionedTickers };
