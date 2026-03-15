import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const VIDEOS_DIR = path.join(__dirname, 'videos');
const SCENES_DIR = path.join(__dirname, 'videos', 'scenes');
const FRAMES_DIR = path.join(__dirname, 'videos', 'frames');
const JOINED_DIR = path.join(__dirname, 'videos', 'joined');
const CUTS_FILE = path.join(__dirname, 'cuts.txt');

/** Chạy FFmpeg cắt đoạn video */
function cutSegment(inputPath, outputPath, startSeconds, durationSeconds) {
  return new Promise((resolve, reject) => {
    const args = [
      '-y',
      '-ss', String(startSeconds),
      '-i', inputPath,
      '-t', String(durationSeconds),
      '-c', 'copy',
      outputPath,
    ];
    const proc = spawn('ffmpeg', args, { stdio: 'pipe' });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg: ${stderr.slice(-500)}`));
    });
    proc.on('error', reject);
  });
}

/** Parse thời gian "0:00" hoặc "90" (giây) */
function parseTime(str) {
  if (typeof str === 'number') return str;
  const s = String(str).trim();
  const parts = s.split(':').map(Number);
  if (parts.length === 1) return parseFloat(parts[0]) || 0;
  if (parts.length === 2) return parts[0] * 60 + (parseFloat(parts[1]) || 0);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + (parseFloat(parts[2]) || 0);
  return 0;
}

/** Lấy danh sách các đoạn cắt từ file cuts.txt
 * Mỗi dòng: start end   hoặc   start duration
 * Ví dụ:
 *   0 60
 *   1:00 2:00
 *   120 30
 */
function readCutsFromFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const lines = fs
    .readFileSync(filePath, 'utf-8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const cuts = [];
  for (const line of lines) {
    const parts = line.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      const start = parseTime(parts[0]);
      const endOrDur = parseTime(parts[1]);
      const duration = endOrDur > start ? endOrDur - start : endOrDur;
      if (duration > 0) cuts.push({ start, duration });
    }
  }
  return cuts.length ? cuts : null;
}

/** Tự tạo danh sách cắt theo độ dài mỗi đoạn (giây) */
function createCutsByDuration(totalDurationSeconds, segmentDuration) {
  const cuts = [];
  let start = 0;
  while (start < totalDurationSeconds) {
    const duration = Math.min(segmentDuration, totalDurationSeconds - start);
    cuts.push({ start, duration });
    start += duration;
  }
  return cuts;
}

/** Lấy thời lượng video bằng ffprobe */
function getDuration(videoPath) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      videoPath,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    proc.stdout.on('data', (d) => { out += d.toString(); });
    proc.on('close', (code) => {
      if (code === 0) {
        const d = parseFloat(out.trim());
        resolve(isNaN(d) ? 0 : d);
      } else reject(new Error('Không đọc được thời lượng video'));
    });
    proc.on('error', reject);
  });
}

/** Tìm file video: từ tham số, hoặc MP4 mới nhất trong videos/ */
function resolveVideoPath(inputArg) {
  if (inputArg && fs.existsSync(inputArg)) return path.resolve(inputArg);
  const files = fs.readdirSync(VIDEOS_DIR).filter((f) => f.endsWith('.mp4'));
  if (files.length === 0) return null;
  return files
    .map((f) => path.join(VIDEOS_DIR, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}

async function cutScenes(videoPath, cuts, outputDir) {
  const baseName = path.basename(videoPath, '.mp4');
  const ext = path.extname(videoPath);
  fs.mkdirSync(outputDir, { recursive: true });

  const results = [];
  for (let i = 0; i < cuts.length; i++) {
    const { start, duration } = cuts[i];
    const outName = `${baseName}_part${String(i + 1).padStart(3, '0')}${ext}`;
    const outPath = path.join(outputDir, outName);
    process.stdout.write(`  [${i + 1}/${cuts.length}] ${outName} (${start}s → ${duration}s)... `);
    try {
      await cutSegment(videoPath, outPath, start, duration);
      results.push(outPath);
      console.log('✓');
    } catch (err) {
      console.log(`✗ ${err.message}`);
    }
  }
  return results;
}

/** Ghép các frame PNG thành video MP4 (fps: 1 frame/giây) */
function joinFrames(frameBaseName, outputDir, fps = 1) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(outputDir, { recursive: true });
    const inputPattern = path.join(FRAMES_DIR, `${frameBaseName}_frame_%04d.png`);
    const outputPath = path.join(outputDir, `${frameBaseName}_joined.mp4`);
    const args = [
      '-y',
      '-framerate', String(fps),
      '-i', inputPattern,
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      outputPath,
    ];
    const proc = spawn('ffmpeg', args, { stdio: 'pipe' });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('close', (code) => {
      if (code === 0) resolve(outputPath);
      else reject(new Error(`FFmpeg: ${stderr.slice(-500)}`));
    });
    proc.on('error', reject);
  });
}

/** Xuất frame ảnh từ N giây đầu video (1 frame/giây) */
function extractFrames(videoPath, durationSeconds, outputDir, fps = 1) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(outputDir, { recursive: true });
    const baseName = path.basename(videoPath, path.extname(videoPath));
    const outPattern = path.join(outputDir, `${baseName}_frame_%04d.png`);
    const args = [
      '-y',
      '-ss', '0',
      '-i', videoPath,
      '-t', String(durationSeconds),
      '-vf', `fps=${fps}`,
      outPattern,
    ];
    const proc = spawn('ffmpeg', args, { stdio: 'pipe' });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg: ${stderr.slice(-500)}`));
    });
    proc.on('error', reject);
  });
}

/** Lấy danh sách bộ frame (baseName + số frame) từ thư mục frames */
function getFrameSets() {
  if (!fs.existsSync(FRAMES_DIR)) return [];
  const files = fs.readdirSync(FRAMES_DIR).filter((f) => f.match(/_frame_\d+\.png$/));
  const groups = {};
  for (const f of files) {
    const m = f.match(/^(.+)_frame_\d+\.png$/);
    if (m) groups[m[1]] = (groups[m[1]] || 0) + 1;
  }
  return Object.entries(groups).map(([base, count]) => ({ base, count }));
}

async function main() {
  const args = process.argv.slice(2);
  const useJoinFrames = args.includes('--join-frames');
  const joinBaseName = useJoinFrames ? (process.env.JOIN_FRAME_BASE || args[args.indexOf('--join-frames') + 1] || '') : null;

  if (joinBaseName) {
    console.log('Ghép frame → video:', joinBaseName);
    try {
      const outPath = await joinFrames(joinBaseName, JOINED_DIR);
      console.log('Hoàn tất. Video đã lưu:', outPath);
    } catch (err) {
      console.error(err.message);
      process.exit(1);
    }
    return;
  }

  const videoArg = args.find((a) => !a.startsWith('-'));
  const segmentSec = parseInt(args[args.indexOf(videoArg) + 1], 10) || 60;
  const useCutsFile = args.includes('--cuts');
  const framesIdx = args.indexOf('--frames');
  const framesSec = framesIdx >= 0 ? parseInt(args[framesIdx + 1], 10) : null;

  const videoPath = resolveVideoPath(videoArg);
  if (!videoPath) {
    console.error('Không tìm thấy file video. Dùng: node cutScene.js [đường-dẫn-video] [độ-dài-đoạn-giây]');
    console.error('  --frames 20   Xuất frame ảnh từ 20 giây đầu (1 frame/giây)');
    console.error('  --cuts         Đọc đoạn cắt từ cuts.txt');
    console.error('  --join-frames  Ghép frame thành video (cần truyền baseName)');
    process.exit(1);
  }

  console.log('Video:', videoPath);
  const totalDuration = await getDuration(videoPath);
  console.log('Tổng thời lượng:', Math.round(totalDuration), 'giây');

  if (framesSec != null) {
    const outDir = FRAMES_DIR;
    console.log('Xuất frame từ', framesSec, 'giây đầu (1 frame/giây) →', outDir);
    try {
      await extractFrames(videoPath, framesSec, outDir);
      const count = Math.min(Math.ceil(framesSec), Math.floor(totalDuration));
      console.log('Hoàn tất. Đã lưu ~', count, 'ảnh.');
    } catch (err) {
      console.error(err.message);
      process.exit(1);
    }
    return;
  }

  let cuts;
  if (useCutsFile) {
    cuts = readCutsFromFile(CUTS_FILE);
    if (!cuts) {
      console.error('Không đọc được cuts từ', CUTS_FILE);
      process.exit(1);
    }
    console.log('Đọc', cuts.length, 'đoạn từ cuts.txt');
  } else {
    cuts = createCutsByDuration(totalDuration, segmentSec);
    console.log('Chia thành', cuts.length, 'đoạn, mỗi đoạn', segmentSec, 'giây');
  }

  const outputDir = SCENES_DIR;
  console.log('Xuất vào:', outputDir, '\n');
  const files = await cutScenes(videoPath, cuts, outputDir);
  console.log('\nHoàn tất.', files.length, 'đoạn đã lưu.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
