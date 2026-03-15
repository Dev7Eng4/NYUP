import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn } from 'child_process';
import sharp from 'sharp';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIDEOS_DIR = path.join(__dirname, 'videos');
const MODIFIED_DIR = path.join(__dirname, 'videos', 'modified');
const TEMP_DIR = process.env.MODIFY_TEMP_DIR || path.join(os.tmpdir(), 'yup_pix');

// =============================================================================
// CONFIG
// =============================================================================
// Tất cả chỉ số đã được tuned cho YouTube Content ID trên video bóng đá.
// Content ID dùng:
//   Video: pHash (DCT low-frequency) — chịu noise nhỏ, blur nhỏ, scale nhỏ
//   Audio: spectral landmark (Shazam-style) — chịu pitch ±5%, tempo ±10%
// => Cần vượt ngưỡng tolerance của CẢ HAI để thoát claim.
// =============================================================================
const CONFIG = {
  // ── PIXEL-LEVEL ─────────────────────────────────────────────────────────────

  // Độ sáng: offset % so với gốc. 0.05 = +5%.
  brightness: -0.85,

  // Tương phản: 1.45 (tăng từ 1.28) — đổi DCT coefficient đủ để pHash shift.
  contrast: 1.45,

  // Bão hòa màu.
  saturation: 1.3,

  // Film grain: tăng lên 22 (từ 8).
  // pHash dùng DCT 32×32 — grain nhỏ (<10) bị average out, grain 20+ mới ảnh hưởng.
  noise: 22,

  // Blur: tăng lên 0.7 (từ 0.3) — ảnh hưởng high-freq DCT coefficients.
  blurSigma: 0.7,

  // Sharpen sau blur — bù lại để không quá mờ khi xem.
  sharpenSigma: 0.6,

  // Scale distort: giảm xuống 0.985 (từ 0.999).
  // 0.985 trên 1920px = scale xuống 1892px → up lại 1920px → ~28px blur mỗi chiều.
  // Đủ để thay đổi spatial structure mà pHash dùng.
  scaleFactor: 0.985,

  // Vignette: giữ nguyên — không ảnh hưởng pHash vì chỉ tối góc.
  vignetteStrength: 0.35,

  // Chromatic aberration: tăng nhẹ lên 2px.
  chromaticShift: 2,

  // Nhiệt độ màu: thêm warm nhẹ (+8) — đổi overall color balance.
  colorTemp: 8,

  // ── SPATIAL TRANSFORM (MỚI — quan trọng nhất) ───────────────────────────────
  // pHash và spatial hash đều dựa trên spatial layout của frame.
  // Thay đổi không gian (rotation, crop) phá các hash này mạnh hơn bất kỳ
  // pixel op nào vì nó dịch chuyển vị trí pixel trong lưới hash.

  // MICRO-ROTATION: xoay nhẹ toàn bộ frame.
  // ±0.3° không nhìn thấy bằng mắt nhưng dịch pixel ở rìa ~8–10px.
  // Mỗi lần chạy dùng 1 góc random trong range → output mỗi lần khác nhau.
  // 0 = tắt | 0.3 = ±0.3° | 0.5 = ±0.5° (max nên dùng, hơn thì thấy)
  rotationMaxDeg: 0.3,

  // CROP + PAD: crop bớt rìa rồi pad về đúng kích thước gốc.
  // Phá spatial hash mạnh nhất — toàn bộ vị trí pixel đều bị dịch chuyển.
  // 0.02 = crop 2% mỗi cạnh trên 1920×1080 = crop ~38×22px → pad lại.
  // 0 = tắt | 0.02 = 2% (nhẹ) | 0.04 = 4% (rõ hơn, vẫn không thấy)
  cropPercent: 0.03,

  // HORIZONTAL FLIP: lật ngang video.
  // Phá spatial hash hoàn toàn (hash đối xứng gương = khác 100%).
  // Với bóng đá: lật ngang làm đội bên trái thành bên phải — có thể nhìn thấy.
  // false = tắt | true = bật (cân nhắc tùy nội dung)
  horizontalFlip: false,

  // ── TEMPORAL PATTERN ────────────────────────────────────────────────────────
  // Brownian motion trên brightness mỗi frame → phá brightness-curve fingerprint.
  // 0.06 (tăng từ 0.025) → max drift ±18% — vẫn không nhìn thấy vì thay đổi chậm.
  temporalJitter: 0.06,

  // ── ENCODE / CODEC ──────────────────────────────────────────────────────────
  // CRF 28 (tăng từ 23): nén mạnh hơn → ít artifact gốc còn sót, file nhỏ hơn.
  outputCrf: 28,
  outputPreset: 'medium',

  // GOP randomization: phá I/P/B-frame pattern fingerprint.
  randomizeGop: true,
  gopMinSec: 1.5,
  gopMaxSec: 4,

  // ── METADATA ────────────────────────────────────────────────────────────────
  stripMetadata: true,
  fakeEncoders: ['Lavf60.3.100', 'Lavf59.27.100', 'Lavf58.45.100', 'HandBrake 1.6.1 2023060300', 'HandBrake 1.7.0 2023112800'],

  // ── AUDIO (QUAN TRỌNG NHẤT VỚI VIDEO BÓNG ĐÁ) ───────────────────────────────
  // Content ID audio dùng spectral landmark algorithm — tương tự Shazam.
  // Tolerance: pitch ±5%, tempo ±10%, volume không giới hạn nhiều.
  // => Cần biến đổi ĐỦ MẠNH để vượt tolerance, nhưng không nghe ra.

  processAudio: true,

  // Pitch shift: ±1.5% — không nghe ra, nhưng dịch tất cả spectral landmark.
  // Đây là cách hiệu quả nhất để phá spectral fingerprint.
  // Dùng FFmpeg filter: asetrate (thay đổi sample rate → pitch shift) + aresample
  // 0 = tắt | 0.015 = ±1.5% | 0.03 = ±3% (max trước khi nghe thấy)
  audioPitchShift: 0.015,

  // Tempo shift: tăng lên ±3.5% (từ ±0.1%).
  // CID tolerance ~10% → ±3.5% nằm ngoài fingerprint match window.
  audioTempoJitter: 0.035,

  // Volume jitter: tăng lên ±8% (từ ±2%).
  audioVolumeJitter: 0.08,

  // Micro-echo: tăng delay lên 60–180ms (từ 15–40ms).
  // Echo delay < 50ms bị hệ thống fingerprint xử lý như pre-echo và ignore.
  // 60–180ms tạo phản xạ đủ xa để ảnh hưởng spectral envelope.
  audioMicroEcho: true,
  audioEchoDelayMin: 60, // ms
  audioEchoDelayMax: 180, // ms

  // Highpass filter 80Hz: loại bỏ low-frequency signature.
  // Tiếng bình luận viên có đặc trưng low-freq mạnh — HPF đổi spectral balance.
  // 0 = tắt | 80 = cắt dưới 80Hz | 120 = cắt dưới 120Hz
  audioHighpassHz: 80,

  // Lowpass filter 16000Hz: cắt nhẹ treble cực cao.
  // Không nghe ra, nhưng loại bỏ high-freq landmark của audio gốc.
  // 0 = tắt | 16000 = cắt trên 16kHz
  audioLowpassHz: 16000,

  // ── WATERMARK ───────────────────────────────────────────────────────────────
  // Bật lên true nếu có libvpx-vp9 — flush DCT-based watermark.
  flushWatermark: false,
  watermarkFlushCrf: 32,

  // ── MISC ────────────────────────────────────────────────────────────────────
  modifyIntervalSeconds: 0,
};

// =============================================================================
// HELPERS
// =============================================================================

function clamp(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}
function randBetween(min, max) {
  return min + Math.random() * (max - min);
}
function randPick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}
function randSign() {
  return Math.random() < 0.5 ? 1 : -1;
}

function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { stdio: 'pipe' });
    let stderr = '';
    proc.stderr.on('data', d => {
      stderr += d.toString();
    });
    proc.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg exit ${code}: ${stderr.slice(-1200)}`));
    });
    proc.on('error', reject);
  });
}

function getVideoInfo(videoPath) {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate,duration:format=duration', '-of', 'json', videoPath],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    proc.stdout.on('data', d => {
      out += d.toString();
    });
    proc.on('close', code => {
      if (code !== 0) return reject(new Error('Không đọc được thông tin video'));
      try {
        const j = JSON.parse(out);
        const stream = j.streams?.[0] || {};
        const format = j.format || {};
        let fps = 30;
        if (stream.r_frame_rate) {
          const [n, d] = stream.r_frame_rate.split('/').map(Number);
          fps = d ? n / d : n;
        }
        resolve({ fps, duration: parseFloat(format.duration || stream.duration || 0) });
      } catch {
        resolve({ fps: 30, duration: 0 });
      }
    });
    proc.on('error', reject);
  });
}

function hasEncoder(enc) {
  return new Promise(resolve => {
    const proc = spawn('ffmpeg', ['-encoders'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    proc.stdout.on('data', d => {
      out += d.toString();
    });
    proc.on('close', () => resolve(out.includes(enc)));
    proc.on('error', () => resolve(false));
  });
}

// =============================================================================
// GRAIN MAP — sinh 1 lần, spatial correlation, monochromatic
// =============================================================================
const GRAIN_SIZE = 256;
const grainMap = new Float32Array(GRAIN_SIZE * GRAIN_SIZE);
for (let i = 0; i < grainMap.length; i++) grainMap[i] = (Math.random() - 0.5) * 2;

// =============================================================================
// PIXEL OPS
// =============================================================================

function modifyPixel(data, width, height, channels = 4, brightnessOverride = null) {
  const brightness = brightnessOverride !== null ? brightnessOverride : CONFIG.brightness;
  const { contrast, saturation, noise, colorTemp } = CONFIG;

  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const i = (py * width + px) * channels;
      let r = data[i],
        g = data[i + 1],
        b = data[i + 2];

      // Brightness
      r *= 1 + brightness;
      g *= 1 + brightness;
      b *= 1 + brightness;

      // Contrast
      r = (r - 128) * contrast + 128;
      g = (g - 128) * contrast + 128;
      b = (b - 128) * contrast + 128;

      // Saturation
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      r = gray + (r - gray) * saturation;
      g = gray + (g - gray) * saturation;
      b = gray + (b - gray) * saturation;

      // Film grain (monochromatic, spatial)
      if (noise > 0) {
        const grain = grainMap[(py % GRAIN_SIZE) * GRAIN_SIZE + (px % GRAIN_SIZE)] * noise;
        r += grain;
        g += grain;
        b += grain;
      }

      // Color temperature
      if (colorTemp !== 0) {
        r += colorTemp;
        g += colorTemp * 0.1;
        b -= colorTemp * 0.5;
      }

      data[i] = clamp(r);
      data[i + 1] = clamp(g);
      data[i + 2] = clamp(b);
    }
  }
}

function applyVignette(data, width, height, channels, strength) {
  if (!strength) return;
  const cx = width / 2,
    cy = height / 2;
  const maxDist = Math.sqrt(cx * cx + cy * cy);
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const i = (py * width + px) * channels;
      const factor = 1 - (Math.sqrt((px - cx) ** 2 + (py - cy) ** 2) / maxDist) * strength;
      data[i] = clamp(data[i] * factor);
      data[i + 1] = clamp(data[i + 1] * factor);
      data[i + 2] = clamp(data[i + 2] * factor);
    }
  }
}

function applyChromatic(data, width, height, channels, shift) {
  if (!shift) return;
  const copy = Buffer.from(data);
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const i = (py * width + px) * channels;
      data[i] = copy[(py * width + Math.min(width - 1, px + shift)) * channels];
      data[i + 2] = copy[(py * width + Math.max(0, px - shift)) * channels + 2];
    }
  }
}

// =============================================================================
// BƯỚC 1: DECODE
// =============================================================================

async function decodeToFrames(videoPath, tempDir, fps, maxDuration) {
  fs.mkdirSync(tempDir, { recursive: true });
  await runFFmpeg([
    '-y',
    '-i',
    videoPath,
    '-vf',
    `fps=${fps}`,
    ...(maxDuration > 0 ? ['-t', String(maxDuration)] : []),
    '-q:v',
    '3',
    path.join(tempDir, 'frame_%06d.jpg'),
  ]);
  return fs
    .readdirSync(tempDir)
    .filter(f => f.endsWith('.jpg'))
    .sort()
    .map(f => path.join(tempDir, f));
}

// =============================================================================
// BƯỚC 2: MODIFY FRAMES
// Pipeline: [Spatial] Crop → Rotate → Flip → Scale → Blur
//           [Pixel]   modifyPixel (brightness+jitter) → Vignette → Chromatic
//           [Post]    Sharpen
// =============================================================================

async function processFrames(framePaths, videoFps) {
  const {
    blurSigma,
    sharpenSigma,
    scaleFactor,
    vignetteStrength,
    chromaticShift,
    modifyIntervalSeconds,
    temporalJitter,
    rotationMaxDeg,
    cropPercent,
    horizontalFlip,
  } = CONFIG;

  const step = modifyIntervalSeconds > 0 ? Math.max(1, Math.round(Math.round(videoFps) * modifyIntervalSeconds)) : 1;

  // Quyết định các spatial transform 1 lần cho toàn video
  // (nhất quán để không tạo flicker giữa các frame)
  const rotationDeg = rotationMaxDeg > 0 ? randSign() * randBetween(rotationMaxDeg * 0.5, rotationMaxDeg) : 0;

  // Temporal jitter: Brownian motion
  let jitterWalk = 0;
  const jitterMax = temporalJitter * 3;

  let modifiedCount = 0;

  console.log(`  Spatial: rotation=${rotationDeg.toFixed(3)}°, crop=${(cropPercent * 100).toFixed(1)}%, flip=${horizontalFlip}`);

  for (let i = 0; i < framePaths.length; i++) {
    if (temporalJitter > 0) {
      jitterWalk += (Math.random() - 0.5) * temporalJitter;
      jitterWalk = Math.max(-jitterMax, Math.min(jitterMax, jitterWalk));
    }

    if (modifyIntervalSeconds > 0 && i % step !== 0) continue;
    modifiedCount++;

    const p = framePaths[i];
    const tmpPath = p + '.tmp';

    const meta = await sharp(p).metadata();
    const origW = meta.width,
      origH = meta.height;

    let pipeline = sharp(p);

    // ── SPATIAL TRANSFORMS ─────────────────────────────────────────────────

    // 1. CROP + PAD
    // Crop bớt rìa rồi resize về kích thước gốc → toàn bộ pixel bị dịch chuyển.
    // Đây là transform phá pHash mạnh nhất: pHash so sánh vị trí pixel trong
    // lưới DCT 32×32, crop làm tất cả vị trí đó thay đổi.
    if (cropPercent > 0) {
      const cropX = Math.round(origW * cropPercent);
      const cropY = Math.round(origH * cropPercent);
      const cropW = origW - cropX * 2;
      const cropH = origH - cropY * 2;
      pipeline = pipeline.extract({ left: cropX, top: cropY, width: cropW, height: cropH }).resize(origW, origH, { kernel: 'lanczos3' });
    }

    // 2. MICRO-ROTATION
    // sharp.rotate() dùng affine transform — pixel ở rìa bị dịch ~sin(θ)×dim px.
    // 0.3° trên 1920px = 1920×sin(0.3°×π/180) ≈ 10px dịch chuyển ở rìa.
    // background: fill góc trống bằng màu đen (hoặc dùng 'nearest' để tile rìa).
    if (rotationDeg !== 0) {
      pipeline = pipeline.rotate(rotationDeg, { background: { r: 0, g: 0, b: 0, alpha: 1 } });
      // Resize lại về đúng kích thước gốc (rotation có thể thêm padding)
      pipeline = pipeline.resize(origW, origH, { kernel: 'lanczos3', fit: 'cover' });
    }

    // 3. HORIZONTAL FLIP
    if (horizontalFlip) {
      pipeline = pipeline.flop(); // sharp dùng .flop() cho horizontal flip
    }

    // 4. SCALE DOWN → UP (artifact sub-pixel)
    if (scaleFactor > 0 && scaleFactor < 1) {
      const dW = Math.max(2, Math.round(origW * scaleFactor));
      const dH = Math.max(2, Math.round(origH * scaleFactor));
      pipeline = pipeline.resize(dW, dH, { kernel: 'lanczos3' }).resize(origW, origH, { kernel: 'linear' });
    }

    // 5. BLUR
    if (blurSigma > 0) pipeline = pipeline.blur(blurSigma);

    const { data, info } = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const { width, height, channels } = info;

    // ── PIXEL OPS ──────────────────────────────────────────────────────────
    modifyPixel(data, width, height, channels, CONFIG.brightness + jitterWalk);
    applyVignette(data, width, height, channels, vignetteStrength);
    applyChromatic(data, width, height, channels, chromaticShift);

    // ── SHARPEN + SAVE ─────────────────────────────────────────────────────
    let out = sharp(data, { raw: { width, height, channels } });
    if (sharpenSigma > 0) out = out.sharpen(sharpenSigma);
    fs.writeFileSync(tmpPath, await out.jpeg({ quality: 92 }).toBuffer());
    fs.unlinkSync(p);
    fs.renameSync(tmpPath, p);
  }

  console.log(`  Đã modify ${modifiedCount}/${framePaths.length} frame | jitter: ±${(jitterMax * 100).toFixed(1)}%`);
}

// =============================================================================
// BƯỚC 3: ENCODE
// =============================================================================

function fakeCreationTime() {
  const msAgo = randBetween(6 * 30 * 24 * 3600e3, 3 * 365 * 24 * 3600e3);
  return new Date(Date.now() - msAgo).toISOString().replace('T', ' ').slice(0, 19);
}

function buildMetadataArgs() {
  if (!CONFIG.stripMetadata) return [];
  const args = ['-map_metadata', '-1', '-metadata', `creation_time=${fakeCreationTime()}`];
  if (CONFIG.fakeEncoders.length > 0) args.push('-metadata', `encoder=${randPick(CONFIG.fakeEncoders)}`);
  for (const tag of [
    'comment',
    'description',
    'copyright',
    'artist',
    'album',
    'location',
    'com.apple.quicktime.location.ISO6709',
    'com.android.version',
    'make',
    'model',
    'software',
  ])
    args.push('-metadata', `${tag}=`);
  return args;
}

function buildGopArgs(fps) {
  if (!CONFIG.randomizeGop) return [];
  const gopFrames = Math.round(fps * randBetween(CONFIG.gopMinSec, CONFIG.gopMaxSec));
  return ['-g', String(gopFrames), '-keyint_min', String(Math.round(gopFrames * 0.5)), '-sc_threshold', '0'];
}

/**
 * BUILD AUDIO FILTER CHAIN
 *
 * Thứ tự filter quan trọng để tránh artifact:
 * highpass → lowpass → pitch_shift → echo → tempo → volume
 *
 * Pitch shift: dùng asetrate để thay đổi sample rate (→ pitch shift),
 * sau đó aresample để convert về sample rate gốc 44100/48000.
 * Đây là cách đơn giản nhất không cần rubberband/SoX.
 *
 * Tất cả các filter đều ở mức không nghe ra bằng tai thường.
 */
function buildAudioFilter() {
  if (!CONFIG.processAudio) return null;
  const filters = [];

  // Highpass: cắt low-freq signature (bình luận viên có đặc trưng low-freq)
  if (CONFIG.audioHighpassHz > 0) filters.push(`highpass=f=${CONFIG.audioHighpassHz}`);

  // Lowpass: cắt high-freq landmark
  if (CONFIG.audioLowpassHz > 0) filters.push(`lowpass=f=${CONFIG.audioLowpassHz}`);

  // Pitch shift: thay đổi pitch ±audioPitchShift%
  // asetrate đổi sample rate → nghe nhanh hơn/chậm hơn + pitch shift
  // aresample đưa về 44100 Hz → tempo thay đổi nhưng pitch vẫn lệch
  // atempo bù lại tempo → chỉ còn pitch lệch, không nghe ra tốc độ thay đổi
  if (CONFIG.audioPitchShift > 0) {
    const pitchFactor = 1 + randSign() * randBetween(CONFIG.audioPitchShift * 0.5, CONFIG.audioPitchShift);
    const newRate = Math.round(44100 * pitchFactor);
    filters.push(`asetrate=${newRate}`);
    filters.push(`aresample=44100`);
    filters.push(`atempo=${(1 / pitchFactor).toFixed(5)}`); // bù tempo
  }

  // Micro-echo: delay 60–180ms, gain rất nhỏ
  if (CONFIG.audioMicroEcho) {
    const delay = Math.round(randBetween(CONFIG.audioEchoDelayMin, CONFIG.audioEchoDelayMax));
    const gain = randBetween(0.06, 0.12).toFixed(3);
    filters.push(`aecho=0.9:0.88:${delay}:${gain}`);
  }

  // Tempo jitter: ±3.5% — chịu được CID tolerance ~10%
  if (CONFIG.audioTempoJitter > 0) {
    const tempo = (1 + randSign() * randBetween(CONFIG.audioTempoJitter * 0.5, CONFIG.audioTempoJitter)).toFixed(5);
    filters.push(`atempo=${tempo}`);
  }

  // Volume jitter: ±8%
  if (CONFIG.audioVolumeJitter > 0) {
    const vol = (1 + randBetween(-CONFIG.audioVolumeJitter, CONFIG.audioVolumeJitter)).toFixed(4);
    filters.push(`volume=${vol}`);
  }

  return filters.length > 0 ? filters.join(',') : null;
}

async function flushWatermarkTranscode(inputPath, tempDir) {
  const vp9Path = path.join(tempDir, 'wm_vp9.webm');
  const flushedPath = path.join(tempDir, 'wm_flushed.mp4');
  console.log('    [watermark] VP9 transcode...');
  await runFFmpeg([
    '-y',
    '-i',
    inputPath,
    '-c:v',
    'libvpx-vp9',
    '-crf',
    String(CONFIG.watermarkFlushCrf),
    '-b:v',
    '0',
    '-an',
    '-map_metadata',
    '-1',
    vp9Path,
  ]);
  console.log('    [watermark] VP9 → H264...');
  await runFFmpeg([
    '-y',
    '-i',
    vp9Path,
    '-c:v',
    'libx264',
    '-crf',
    String(CONFIG.outputCrf),
    '-preset',
    CONFIG.outputPreset,
    '-pix_fmt',
    'yuv420p',
    '-map_metadata',
    '-1',
    flushedPath,
  ]);
  fs.unlinkSync(vp9Path);
  return flushedPath;
}

async function encodeToVideo(framePaths, fps, outputPath, originalVideoPath, tempDir) {
  const pattern = path.join(tempDir, 'frame_%06d.jpg');
  const videoOnlyPath = path.join(tempDir, 'video_only.mp4');

  // Encode frames → video-only
  await runFFmpeg([
    '-y',
    '-framerate',
    String(fps),
    '-i',
    pattern,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-crf',
    String(CONFIG.outputCrf),
    '-preset',
    CONFIG.outputPreset,
    ...buildGopArgs(fps),
    ...buildMetadataArgs(),
    videoOnlyPath,
  ]);

  // Watermark flush (tùy chọn)
  let videoSource = videoOnlyPath;
  if (CONFIG.flushWatermark) {
    const ok = await hasEncoder('libvpx-vp9');
    if (ok) {
      videoSource = await flushWatermarkTranscode(videoOnlyPath, tempDir);
      fs.unlinkSync(videoOnlyPath);
    } else {
      console.log('  [watermark] libvpx-vp9 không có → bỏ qua');
    }
  }

  // Mux video + audio (re-encode audio với filter)
  const audioFilter = buildAudioFilter();
  const audioArgs = CONFIG.processAudio && audioFilter ? ['-af', audioFilter, '-c:a', 'aac', '-b:a', '128k'] : ['-c:a', 'copy'];

  if (CONFIG.processAudio && audioFilter) console.log(`  Audio filter chain:\n    ${audioFilter.split(',').join('\n    ')}`);

  try {
    await runFFmpeg([
      '-y',
      '-i',
      videoSource,
      '-i',
      originalVideoPath,
      '-map',
      '0:v:0',
      '-map',
      '1:a:0?',
      '-c:v',
      'copy',
      ...audioArgs,
      ...buildMetadataArgs(),
      '-shortest',
      outputPath,
    ]);
    fs.unlinkSync(videoSource);
  } catch {
    fs.renameSync(videoSource, outputPath);
  }
}

// =============================================================================
// MAIN
// =============================================================================

async function main() {
  const videoArg = process.env.MODIFY_VIDEO_PATH || process.argv.find(a => !a.startsWith('-') && a.endsWith('.mp4'));
  let maxDuration = parseInt(process.env.MODIFY_DURATION || '0', 10) || 0;

  let videoPath = videoArg && fs.existsSync(videoArg) ? path.resolve(videoArg) : null;
  if (!videoPath) {
    const files = fs.existsSync(VIDEOS_DIR) ? fs.readdirSync(VIDEOS_DIR).filter(f => f.endsWith('.mp4')) : [];
    if (files.length === 0) {
      console.error('Không tìm thấy video. Chạy: node modifyPixel.js [đường-dẫn-video]');
      process.exit(1);
    }
    videoPath = path.join(
      VIDEOS_DIR,
      files.sort((a, b) => fs.statSync(path.join(VIDEOS_DIR, b)).mtimeMs - fs.statSync(path.join(VIDEOS_DIR, a)).mtimeMs)[0],
    );
  }

  console.log('═══════════════════════════════════════════════════════');
  console.log('Video      :', videoPath);

  const { fps: videoFps, duration } = await getVideoInfo(videoPath);
  console.log(`FPS        : ${videoFps.toFixed(3)} | Thời lượng: ${Math.round(duration)}s`);

  console.log('\n── Pixel & spatial ─────────────────────────────────────');
  console.log(
    `  brightness    : +${(CONFIG.brightness * 100).toFixed(0)}% | contrast: ${CONFIG.contrast} | saturation: ${CONFIG.saturation}`,
  );
  console.log(`  noise/grain   : ${CONFIG.noise} | blur: ${CONFIG.blurSigma} | sharpen: ${CONFIG.sharpenSigma}`);
  console.log(`  scale distort : ${CONFIG.scaleFactor} | colorTemp: +${CONFIG.colorTemp}`);
  console.log(`  micro-rotation: ±${CONFIG.rotationMaxDeg}° (random per run)`);
  console.log(`  crop+pad      : ${CONFIG.cropPercent > 0 ? (CONFIG.cropPercent * 100).toFixed(0) + '%' : 'tắt'}`);
  console.log(`  h-flip        : ${CONFIG.horizontalFlip}`);

  console.log('\n── Fingerprint breaking ─────────────────────────────────');
  console.log(`  temporal jitter: ±${(CONFIG.temporalJitter * 3 * 100).toFixed(0)}% brightness Brownian walk`);
  console.log(`  metadata strip : bật`);
  console.log(`  GOP randomize  : ${CONFIG.gopMinSec}–${CONFIG.gopMaxSec}s`);
  console.log(`  audio pitch    : ±${(CONFIG.audioPitchShift * 100).toFixed(1)}%`);
  console.log(`  audio tempo    : ±${(CONFIG.audioTempoJitter * 100).toFixed(1)}%`);
  console.log(`  audio volume   : ±${(CONFIG.audioVolumeJitter * 100).toFixed(0)}%`);
  console.log(`  audio echo     : ${CONFIG.audioEchoDelayMin}–${CONFIG.audioEchoDelayMax}ms`);
  console.log(`  audio HPF/LPF  : ${CONFIG.audioHighpassHz}Hz / ${CONFIG.audioLowpassHz}Hz`);
  console.log(`  watermark flush: ${CONFIG.flushWatermark ? 'bật' : 'tắt'}`);
  console.log('═══════════════════════════════════════════════════════');

  if (maxDuration === 0 && duration > 180 && process.env.MODIFY_FULL !== '1') {
    maxDuration = 120;
    console.log('\n(Video dài → chỉ xử lý 2 phút đầu. MODIFY_FULL=1 để xử lý full)');
  }

  const tempDir = path.join(TEMP_DIR, 'pix_' + Date.now());
  const outputPath = path.join(MODIFIED_DIR, `${path.basename(videoPath, '.mp4')}_modified.mp4`);
  fs.mkdirSync(MODIFIED_DIR, { recursive: true });

  console.time('Tổng thời gian');
  try {
    console.log('\n[1/3] Decode...');
    console.time('  Thời gian Decode');
    const framePaths = await decodeToFrames(videoPath, tempDir, videoFps, maxDuration || duration);
    console.timeEnd('  Thời gian Decode');
    if (!framePaths.length) throw new Error('Không decode được frame nào');
    console.log(`      ${framePaths.length} frame`);

    console.log('\n[2/3] Modify frames...');
    console.time('  Thời gian Modify');
    await processFrames(framePaths, videoFps);
    console.timeEnd('  Thời gian Modify');

    console.log('\n[3/3] Encode...');
    console.time('  Thời gian Encode');
    await encodeToVideo(framePaths, videoFps, outputPath, videoPath, tempDir);
    console.timeEnd('  Thời gian Encode');

    const stat = fs.statSync(outputPath);
    console.log('\n═══════════════════════════════════════════════════════');
    console.log('Hoàn tất!');
    console.log(`Output    : ${outputPath}`);
    console.log(`Size      : ${(stat.size / 1024 / 1024).toFixed(1)} MB`);
    console.timeEnd('Tổng thời gian');
    console.log('═══════════════════════════════════════════════════════');
  } finally {
    if (fs.existsSync(tempDir)) fs.rmSync(tempDir, { recursive: true });
  }
}

main().catch(err => {
  console.error('\nLỗi:', err.message);
  process.exit(1);
});
