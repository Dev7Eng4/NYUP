/**
 * addOverlay.js - Thêm lớp ảnh overlay với opacity lên video
 * Ảnh được chọn từ folder background/
 * Chạy: node addOverlay.js [video.mp4] hoặc qua ADD_VIDEO_PATH
 *
 * Tối ưu tốc độ:
 * - preset ultrafast (nhanh nhất, file lớn hơn) - set ADD_OVERLAY_PRESET=veryfast cho file nhỏ hơn
 * - ADD_OVERLAY_USE_NVENC=1 thử dùng GPU NVIDIA nếu có (nhanh hơn 5-10x)
 */

import fs from 'fs';
import path from 'path';
import inquirer from 'inquirer';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIDEOS_DIR = path.join(__dirname, 'videos');
const BACKGROUND_DIR = path.join(__dirname, 'background');
const OVERLAYED_DIR = path.join(__dirname, 'videos', 'overlayed');

const OPACITY = parseFloat(process.env.ADD_OVERLAY_OPACITY || '0.5');
// Mặc định bật NVENC nếu có GPU NVIDIA (nhanh gần CapCut). ADD_OVERLAY_USE_NVENC=0 để tắt.
const USE_NVENC = process.env.ADD_OVERLAY_USE_NVENC !== '0';

/** Lấy thông tin video */
function getVideoMeta(videoPath) {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', videoPath],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    proc.stdout.on('data', (d) => { out += d.toString(); });
    proc.on('close', (code) => {
      if (code !== 0) return reject(new Error('Không đọc được thông tin video'));
      try {
        const j = JSON.parse(out);
        const s = j.streams?.[0] || {};
        resolve({ width: parseInt(s.width, 10) || 1920, height: parseInt(s.height, 10) || 1080 });
      } catch {
        reject(new Error('Parse ffprobe thất bại'));
      }
    });
    proc.on('error', reject);
  });
}

/** Chạy FFmpeg */
function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { stdio: 'pipe', cwd: __dirname });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg exit ${code}: ${stderr.slice(-800)}`));
    });
    proc.on('error', reject);
  });
}

/** Lấy danh sách ảnh từ folder background */
function getBackgroundImages() {
  if (!fs.existsSync(BACKGROUND_DIR)) return [];
  const exts = ['.png', '.jpg', '.jpeg', '.webp'];
  return fs
    .readdirSync(BACKGROUND_DIR)
    .filter((f) => exts.some((e) => f.toLowerCase().endsWith(e)))
    .map((f) => path.join(BACKGROUND_DIR, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
}

/** Chọn ảnh overlay từ folder background */
async function selectOverlayImage() {
  const images = getBackgroundImages();
  if (images.length === 0) {
    console.error('Không tìm thấy ảnh nào trong folder background/');
    return null;
  }
  const { imagePath } = await inquirer.prompt([
    {
      type: 'list',
      name: 'imagePath',
      message: 'Chọn ảnh overlay từ folder background:',
      choices: images.map((p) => ({ name: path.basename(p), value: p })),
      pageSize: 15,
      loop: true,
    },
  ]);
  return imagePath;
}

/** Thêm overlay ảnh lên video */
async function addOverlay(videoPath, imagePath) {
  const meta = await getVideoMeta(videoPath);
  const { width: w, height: h } = meta;

  fs.mkdirSync(OVERLAYED_DIR, { recursive: true });
  const baseName = path.basename(videoPath, path.extname(videoPath));
  const outputPath = path.join(OVERLAYED_DIR, `${baseName}_overlayed.mp4`);

  const filterLine = `[1:v]scale=${w}:${h},format=rgba,colorchannelmixer=aa=${OPACITY}[img];[0:v][img]overlay=0:0:format=auto[vout]`;
  const filterFile = path.join(OVERLAYED_DIR, '.overlay_filter.tmp');
  fs.writeFileSync(filterFile, filterLine, 'utf8');

  const preset = process.env.ADD_OVERLAY_PRESET || 'ultrafast';
  // Pipeline GPU giống CapCut: hwaccel decode (NVDEC) + h264_nvenc encode (NVENC)
  const hwaccel = USE_NVENC
    ? ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda']
    : process.env.ADD_OVERLAY_HWACCEL === '1'
      ? ['-hwaccel', 'auto']
      : [];
  const args = [
    '-y',
    ...hwaccel,
    '-i',
    videoPath,
    '-loop',
    '1',
    '-i',
    imagePath,
    '-filter_complex_script',
    filterFile,
    '-map',
    '[vout]',
    '-map',
    '0:a?',
    '-c:v',
    USE_NVENC ? 'h264_nvenc' : 'libx264',
    ...(USE_NVENC ? ['-cq', '23'] : ['-preset', preset, '-crf', '23']),
    '-threads',
    USE_NVENC ? '0' : '0',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'copy',
    '-shortest',
    outputPath,
  ];

  console.log('Đang thêm overlay...');
  console.log('  Video:', path.basename(videoPath));
  console.log('  Ảnh:', path.basename(imagePath));
  console.log('  Opacity:', OPACITY);
  console.log('  Encoder:', USE_NVENC ? 'h264_nvenc (GPU)' : `libx264 preset=${preset}`);
  try {
    await runFFmpeg(args);
  } catch (err) {
    if (USE_NVENC) {
      console.log('NVENC không khả dụng, chuyển sang libx264...');
      const fallbackArgs = [
        '-y', '-i', videoPath, '-loop', '1', '-i', imagePath,
        '-filter_complex_script', filterFile,
        '-map', '[vout]', '-map', '0:a?',
        '-c:v', 'libx264', '-preset', preset, '-crf', '23', '-threads', '0',
        '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-shortest', outputPath,
      ];
      await runFFmpeg(fallbackArgs);
    } else {
      throw err;
    }
  }
  return outputPath;
}

/** Resolve video path */
function resolveVideoPath(arg) {
  if (arg && fs.existsSync(arg)) return path.resolve(arg);
  const envPath = process.env.ADD_VIDEO_PATH;
  if (envPath && fs.existsSync(envPath)) return path.resolve(envPath);
  const files = fs.readdirSync(VIDEOS_DIR).filter((f) => f.endsWith('.mp4'));
  if (files.length === 0) return null;
  return files.map((f) => path.join(VIDEOS_DIR, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}

async function main() {
  const videoArg = process.argv[2];
  const videoPath = resolveVideoPath(videoArg);

  if (!videoPath) {
    console.error('Không tìm thấy video. Dùng: node addOverlay.js [video.mp4]');
    console.error('  Hoặc set env ADD_VIDEO_PATH');
    process.exit(1);
  }

  const imagePath = await selectOverlayImage();
  if (!imagePath) process.exit(1);

  console.log('Input video:', videoPath);
  const outPath = await addOverlay(videoPath, imagePath);
  console.log('Hoàn tất. Output:', outPath);
}

main().catch((err) => {
  console.error('Lỗi:', err.message);
  process.exit(1);
});
