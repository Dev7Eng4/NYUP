import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import youtubedl from 'youtube-dl-exec';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const INPUT_FILE = path.join(__dirname, 'input.txt');
const OUTPUT_DIR = path.join(__dirname, 'videos');

// Đảm bảo thư mục output tồn tại
if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

function readUrls(filePath) {
  if (!fs.existsSync(filePath)) {
    console.error(`Không tìm thấy file: ${filePath}`);
    console.log('Tạo file input.txt với mỗi dòng là một URL video.');
    process.exit(1);
  }

  const content = fs.readFileSync(filePath, 'utf-8');
  return content
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'));
}

function saveMetadata(fileBasePath, info) {
  const meta = {
    title: info.title || '',
    description: info.description || '',
    tags: info.tags || [],
    url: info.webpage_url || info.url || '',
    uploader: info.uploader || '',
    duration: info.duration_string || info.duration || '',
    upload_date: info.upload_date || '',
  };
  const jsonPath = `${fileBasePath}.info.json`;
  fs.writeFileSync(jsonPath, JSON.stringify(meta, null, 2), 'utf-8');
  return jsonPath;
}

function getVideoInfo(rawInfo) {
  if (!rawInfo) return null;
  if (rawInfo._type === 'playlist' && rawInfo.entries?.[0]) {
    return rawInfo.entries[0];
  }
  if (rawInfo._type === 'video' || rawInfo.title !== undefined) return rawInfo;
  return null;
}

/** Tìm file MP4 mới nhất trong OUTPUT_DIR (video vừa tải) */
function findLatestMp4() {
  const files = fs.readdirSync(OUTPUT_DIR).filter(f => f.endsWith('.mp4'));
  if (files.length === 0) return null;
  return files.map(f => path.join(OUTPUT_DIR, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}

/** Dùng FFmpeg tách audio từ MP4 sang MP3 */
function extractAudioWithFFmpeg(mp4Path) {
  return new Promise((resolve, reject) => {
    const mp3Path = mp4Path.replace(/\.mp4$/i, '.mp3');
    const proc = spawn('ffmpeg', ['-i', mp4Path, '-vn', '-acodec', 'libmp3lame', '-q:a', '2', '-y', mp3Path], {
      stdio: 'inherit',
    });
    proc.on('close', code => (code === 0 ? resolve() : reject(new Error(`FFmpeg exit code: ${code}`))));
    proc.on('error', reject);
  });
}

async function downloadVideo(url) {
  const outputTemplate = path.join(OUTPUT_DIR, '%(title)s.%(ext)s').replace(/\\/g, '/');

  // 1. Lấy metadata trước
  let info;
  try {
    const rawOutput = await youtubedl(url, { dumpSingleJson: true, noPlaylist: true });
    const rawInfo = typeof rawOutput === 'string' ? JSON.parse(rawOutput) : rawOutput;
    info = getVideoInfo(rawInfo);
    if (info) {
      console.log(`  Tiêu đề: ${info.title || '(không có)'}`);
      if (info.tags?.length) console.log(`  Tags: ${info.tags.slice(0, 5).join(', ')}${info.tags.length > 5 ? '...' : ''}`);
    }
  } catch (e) {
    console.log('  Không lấy được metadata, tiếp tục tải...');
  }

  // 2. Tải video (MP4, chất lượng cao nhất)
  await youtubedl(
    url,
    {
      output: outputTemplate,
      noPlaylist: true,
      format: 'bv*+ba/best',
      mergeOutputFormat: 'mp4',
    },
    { stdio: 'inherit' },
  );

  // 3. Tách audio riêng (MP3): thử download → fallback FFmpeg từ MP4
  console.log(`\n  Đang tách audio...`);
  try {
    await youtubedl(
      url,
      {
        output: outputTemplate,
        noPlaylist: true,
        extractAudio: true,
        audioFormat: 'mp3',
      },
      { stdio: 'inherit' },
    );
    console.log(`\n  ✓ Đã lưu file audio`);
  } catch (audioErr) {
    console.log(`\n  Tải audio trực tiếp thất bại, thử FFmpeg...`);
    const mp4Path = findLatestMp4();
    if (mp4Path) {
      try {
        await extractAudioWithFFmpeg(mp4Path);
        console.log(`\n  ✓ Đã tách audio bằng FFmpeg`);
      } catch (ffErr) {
        console.error(`\n  ✗ Lỗi tách audio:`, ffErr.message);
      }
    } else {
      console.error(`\n  ✗ Không tìm thấy file MP4 để tách audio. Lỗi ban đầu:`, audioErr.message);
    }
  }

  // 4. Lưu metadata
  if (info) {
    const baseName = path.join(OUTPUT_DIR, (info.title || 'video').replace(/[<>:"/\\|?*]/g, '_'));
    const metaPath = saveMetadata(baseName, info);
    console.log(`\n  Đã lưu metadata: ${path.basename(metaPath)}`);
  }
}

async function main() {
  console.log('Đọc file input.txt...');
  const urls = readUrls(INPUT_FILE);

  if (urls.length === 0) {
    console.log('Không có URL nào trong input.txt');
    return;
  }

  console.log(`Tìm thấy ${urls.length} URL. Bắt đầu tải...\n`);

  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    console.log(`\n[${i + 1}/${urls.length}] Đang tải: ${url}`);
    try {
      await downloadVideo(url);
      console.log(`\n✓ Hoàn thành: ${url}`);
    } catch (err) {
      console.error(`\n✗ Lỗi: ${url}`, err.message);
    }
  }

  console.log('\nHoàn tất!');
}

main().catch(err => {
  console.error('Lỗi:', err);
  process.exit(1);
});
