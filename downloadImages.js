/**
 * Tải chỉ hình ảnh (thumbnail) từ URL trong input.txt
 * Không tải video, không tải âm thanh - chỉ thumbnail/preview
 */
import fs from 'fs';
import path from 'path';
import youtubedl from 'youtube-dl-exec';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INPUT_FILE = path.join(__dirname, 'input.txt');
const OUTPUT_DIR = path.join(__dirname, 'videos', 'thumbnails');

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

async function downloadThumbnail(url) {
  const outputTemplate = path.join(OUTPUT_DIR, '%(title)s.%(ext)s').replace(/\\/g, '/');
  await youtubedl(url, {
    output: outputTemplate,
    noPlaylist: true,
    skipDownload: true,
    writeThumbnail: true,
    convertThumbnails: 'jpg',
  }, { stdio: 'inherit' });
}

async function main() {
  console.log('Đọc file input.txt...');
  const urls = readUrls(INPUT_FILE);
  if (urls.length === 0) {
    console.log('Không có URL nào trong input.txt');
    return;
  }
  console.log(`Tìm thấy ${urls.length} URL. Tải thumbnail (chỉ ảnh, không video/audio)...\n`);
  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    console.log(`\n[${i + 1}/${urls.length}] ${url}`);
    try {
      await downloadThumbnail(url);
      console.log('✓');
    } catch (err) {
      console.error('✗', err.message);
    }
  }
  console.log('\nHoàn tất. Thumbnail lưu tại:', OUTPUT_DIR);
}

main().catch((err) => {
  console.error('Lỗi:', err);
  process.exit(1);
});
