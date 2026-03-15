/**
 * Tải video KHÔNG CÓ âm thanh (chỉ hình ảnh, video câm)
 * Dùng yt-dlp + FFmpeg post-processor để bỏ track âm thanh
 */
import fs from 'fs';
import path from 'path';
import youtubedl from 'youtube-dl-exec';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INPUT_FILE = path.join(__dirname, 'input.txt');
const OUTPUT_DIR = path.join(__dirname, 'videos');

if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

function readUrls(filePath) {
  if (!fs.existsSync(filePath)) {
    console.error(`Không tìm thấy file: ${filePath}`);
    process.exit(1);
  }
  return fs
    .readFileSync(filePath, 'utf-8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

function getVideoInfo(rawInfo) {
  if (!rawInfo) return null;
  if (rawInfo._type === 'playlist' && rawInfo.entries?.[0]) return rawInfo.entries[0];
  if (rawInfo._type === 'video' || rawInfo.title !== undefined) return rawInfo;
  return null;
}

async function downloadVideoNoAudio(url) {
  const outputTemplate = path.join(OUTPUT_DIR, '%(title)s.%(ext)s').replace(/\\/g, '/');

  let info;
  try {
    const rawOutput = await youtubedl(url, { dumpSingleJson: true, noPlaylist: true });
    const rawInfo = typeof rawOutput === 'string' ? JSON.parse(rawOutput) : rawOutput;
    info = getVideoInfo(rawInfo);
    if (info) console.log(`  Tiêu đề: ${info.title || '(không có)'}`);
  } catch (e) {
    console.log('  Không lấy được metadata...');
  }

  // Tải video + audio, sau đó dùng postprocessor bỏ âm thanh (-an)
  await youtubedl(
    url,
    {
      output: outputTemplate,
      noPlaylist: true,
      format: 'bv*+ba/best',
      mergeOutputFormat: 'mp4',
      postprocessorArgs: ['FFmpeg:-an'],
    },
    { stdio: 'inherit' }
  );
}

async function main() {
  console.log('Đọc file input.txt...');
  const urls = readUrls(INPUT_FILE);
  if (urls.length === 0) {
    console.log('Không có URL nào trong input.txt');
    return;
  }
  console.log(`Tìm thấy ${urls.length} URL. Tải video (không âm thanh)...\n`);
  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    console.log(`\n[${i + 1}/${urls.length}] ${url}`);
    try {
      await downloadVideoNoAudio(url);
      console.log('✓');
    } catch (err) {
      console.error('✗', err.message);
    }
  }
  console.log('\nHoàn tất. Video (câm) lưu tại:', OUTPUT_DIR);
}

main().catch((err) => {
  console.error('Lỗi:', err);
  process.exit(1);
});
