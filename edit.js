/**
 * edit.js - Xử lý video: crop 40% viền, zoom về kích thước gốc, overlay + text mờ
 * Chạy: node edit.js [video.mp4] hoặc qua EDIT_VIDEO_PATH
 */

import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIDEOS_DIR = path.join(__dirname, 'videos');
const EDITED_DIR = path.join(__dirname, 'videos', 'edited');
const FONTS_DIR = path.join(__dirname, 'fonts');

// Config có thể override qua env
const CROP_PERCENT = parseFloat(process.env.EDIT_CROP_PERCENT || '60') / 100; // 40% viền
const OVERLAY_OPACITY = parseFloat(process.env.EDIT_OVERLAY_OPACITY || '0.2');
const TEXT_OPACITY = parseFloat(process.env.EDIT_TEXT_OPACITY || '0.35');
const TEXT_CONTENT = process.env.EDIT_TEXT || 'Watermark';

/** Lấy thông tin video (width, height, fps) */
function getVideoMeta(videoPath) {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate', '-of', 'json', videoPath],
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
        const s = j.streams?.[0] || {};
        let fps = 30;
        if (s.r_frame_rate) {
          const [n, d] = s.r_frame_rate.split('/').map(Number);
          fps = d ? n / d : n;
        }
        resolve({
          width: parseInt(s.width, 10) || 1920,
          height: parseInt(s.height, 10) || 1080,
          fps,
        });
      } catch {
        reject(new Error('Parse ffprobe thất bại'));
      }
    });
    proc.on('error', reject);
  });
}

/** Chạy FFmpeg với filter chain */
function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { stdio: 'pipe', cwd: __dirname });
    let stderr = '';
    proc.stderr.on('data', d => {
      stderr += d.toString();
    });
    proc.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg exit ${code}: ${stderr.slice(-800)}`));
    });
    proc.on('error', reject);
  });
}

/** Đảm bảo font tồn tại - trên Windows copy arial vào fonts/ (đường dẫn tương đối tránh lỗi parse C:) */
function ensureFont() {
  if (process.platform === 'win32') {
    const dest = path.join(FONTS_DIR, 'arial.ttf');
    if (fs.existsSync(dest)) return 'fonts/arial.ttf';
    const src = 'C:\\Windows\\Fonts\\arial.ttf';
    if (fs.existsSync(src)) {
      fs.mkdirSync(FONTS_DIR, { recursive: true });
      fs.copyFileSync(src, dest);
      return 'fonts/arial.ttf';
    }
  }
  const unixCandidates = ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/TTF/DejaVuSans.ttf'];
  for (const p of unixCandidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/** Xử lý video: crop 40% viền -> zoom lại -> overlay -> text */
async function editVideo(inputPath) {
  const meta = await getVideoMeta(inputPath);
  const { width: w, height: h } = meta;

  fs.mkdirSync(EDITED_DIR, { recursive: true });
  const baseName = path.basename(inputPath, path.extname(inputPath));
  const outputPath = path.join(EDITED_DIR, `${baseName}_edited.mp4`);

  // Cắt 40% viền = crop 20% mỗi cạnh (trái, phải, trên, dưới)
  // Giữ center 60% rồi scale về kích thước gốc
  const keepRatio = 1 - CROP_PERCENT; // 0.6 khi cắt 40%
  const cropX = `iw*${(CROP_PERCENT / 2).toFixed(4)}`;
  const cropY = `ih*${(CROP_PERCENT / 2).toFixed(4)}`;
  const cropW = `iw*${keepRatio.toFixed(4)}`;
  const cropH = `ih*${keepRatio.toFixed(4)}`;
  const scaleBack = (1 / keepRatio).toFixed(4);

  // Filter chain: crop → scale → overlay → text
  // Dùng filter_complex_script (file) để tránh escape trên Windows
  const cropScale = `crop=${cropW}:${cropH}:${cropX}:${cropY},scale=trunc(iw*${scaleBack}/2)*2:trunc(ih*${scaleBack}/2)*2`;
  const overlayFilter = `drawbox=x=0:y=0:w=iw:h=ih:color=black@${OVERLAY_OPACITY}:t=fill`;
  const fontPath = ensureFont();
  const fontPart = fontPath ? `fontfile='${fontPath.replace(/\\/g, '/')}':` : '';
  const textEscaped = TEXT_CONTENT.replace(/'/g, "'\\''");
  const textFilter = `drawtext=${fontPart}text='${textEscaped}':x=(w-text_w)/2:y=(h-text_h)/2:fontsize=48:fontcolor=white@${TEXT_OPACITY}`;

  const filterLine = `[0:v]${cropScale},${overlayFilter},${textFilter}[vout]`;

  const filterFile = path.join(EDITED_DIR, '.edit_filter.tmp');
  fs.writeFileSync(filterFile, filterLine, 'utf8');

  const args = [
    '-y',
    '-i',
    inputPath,
    '-filter_complex_script',
    filterFile,
    '-map',
    '[vout]',
    '-map',
    '0:a?',
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '23',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'copy',
    outputPath,
  ];

  console.log('Đang xử lý video...');
  console.log('  Crop:', Math.round(CROP_PERCENT * 100) + '% viền, zoom về', w, 'x', h);
  console.log('  Overlay: opacity', OVERLAY_OPACITY);
  console.log('  Text: "' + TEXT_CONTENT + '" opacity', TEXT_OPACITY);
  await runFFmpeg(args);
  return outputPath;
}

/** Resolve video path từ arg hoặc env */
function resolveVideoPath(arg) {
  if (arg && fs.existsSync(arg)) return path.resolve(arg);
  const envPath = process.env.EDIT_VIDEO_PATH;
  if (envPath && fs.existsSync(envPath)) return path.resolve(envPath);
  const files = fs.readdirSync(VIDEOS_DIR).filter(f => f.endsWith('.mp4'));
  if (files.length === 0) return null;
  return files.map(f => path.join(VIDEOS_DIR, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}

async function main() {
  const arg = process.argv.find(a => !a.startsWith('-') && a.endsWith('.mp4'));
  const videoPath = resolveVideoPath(arg);

  if (!videoPath) {
    console.error('Không tìm thấy video. Dùng: node edit.js [video.mp4]');
    console.error('  Hoặc set env EDIT_VIDEO_PATH');
    console.error('  Env: EDIT_TEXT, EDIT_OVERLAY_OPACITY, EDIT_TEXT_OPACITY, EDIT_CROP_PERCENT');
    process.exit(1);
  }

  console.log('Input:', videoPath);
  const outPath = await editVideo(videoPath);
  console.log('Hoàn tất. Output:', outPath);
}

main().catch(err => {
  console.error('Lỗi:', err.message);
  process.exit(1);
});
