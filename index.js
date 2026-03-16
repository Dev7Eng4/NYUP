import inquirer from 'inquirer';
import fs from 'fs';
import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIDEOS_DIR = path.join(__dirname, 'videos');
const FRAMES_DIR = path.join(__dirname, 'videos', 'frames');

const CHOICES = [
  { name: 'Download video (tải từ input.txt)', value: 'download' },
  { name: 'Download video không âm thanh (chỉ hình, câm)', value: 'downloadVideoOnly' },
  { name: 'Cut frame (xuất frame ảnh từ 20 giây đầu)', value: 'frames' },
  { name: 'Cut scene (chia đoạn video theo thời gian)', value: 'cut' },
  { name: 'Cut scene từ cuts.txt', value: 'cutCuts' },
  { name: 'Ghép frame thành video', value: 'joinFrames' },
  { name: 'Modify pixel (decode → modify → encode)', value: 'modifyPixel' },
  { name: 'Remake video (xử lý chống fingerprint)', value: 'remake' },
  { name: 'Remake video subtle (tinh tế, video vẫn xem bình thường)', value: 'remakeSubtle' },
  { name: 'Edit video (crop 40% viền + overlay + text giữa màn hình)', value: 'edit' },
  { name: 'Add overlay (thêm ảnh opacity lên video từ folder background)', value: 'addOverlay' },
  { name: 'Thoát', value: 'exit' },
];

/** Lấy danh sách file MP4 trong thư mục videos, mới nhất trước */
function getVideoFiles() {
  if (!fs.existsSync(VIDEOS_DIR)) return [];
  return fs
    .readdirSync(VIDEOS_DIR)
    .filter(f => f.endsWith('.mp4'))
    .map(f => path.join(VIDEOS_DIR, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
}

/** Lấy danh sách bộ frame (baseName + số frame) từ thư mục frames */
function getFrameSets() {
  if (!fs.existsSync(FRAMES_DIR)) return [];
  const files = fs.readdirSync(FRAMES_DIR).filter(f => f.match(/_frame_\d+\.png$/));
  const groups = {};
  for (const f of files) {
    const m = f.match(/^(.+)_frame_\d+\.png$/);
    if (m) groups[m[1]] = (groups[m[1]] || 0) + 1;
  }
  return Object.entries(groups).map(([base, count]) => ({ base, count }));
}

/** Chọn file video từ folder videos */
async function selectVideoFile() {
  const files = getVideoFiles();
  if (files.length === 0) {
    console.error('Không tìm thấy file video nào trong folder videos/');
    return null;
  }
  const { videoPath } = await inquirer.prompt([
    {
      type: 'list',
      name: 'videoPath',
      message: 'Chọn file video:',
      choices: files.map(p => ({ name: path.basename(p), value: p })),
      pageSize: 15,
      loop: true,
    },
  ]);
  return videoPath;
}

/** Chọn bộ frame để ghép thành video */
async function selectFrameSet() {
  const sets = getFrameSets();
  if (sets.length === 0) {
    console.error('Không tìm thấy bộ frame nào trong folder videos/frames/');
    return null;
  }
  const { baseName } = await inquirer.prompt([
    {
      type: 'list',
      name: 'baseName',
      message: 'Chọn bộ frame cần ghép:',
      choices: sets.map(s => ({ name: `${s.base} (${s.count} ảnh)`, value: s.base })),
      pageSize: 15,
      loop: true,
    },
  ]);
  return baseName;
}

/** Chạy script con với stdio kế thừa. Dùng env để truyền baseName có khoảng trắng. */
function runScript(scriptPath, args = [], envExtra = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn('node', [scriptPath, ...args], {
      stdio: 'inherit',
      cwd: __dirname,
      env: { ...process.env, ...envExtra },
    });
    proc.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`Process exited with code ${code}`));
    });
    proc.on('error', reject);
  });
}

/** Chạy script Python với stdio kế thừa. Ưu tiên python từ venv nếu có. */
function runPythonScript(scriptPath, args = []) {
  const venvPython = path.join(__dirname, 'venv', 'Scripts', 'python.exe');
  const pythonCmd = fs.existsSync(venvPython) ? venvPython : 'python';
  const absScriptPath = path.isAbsolute(scriptPath) ? scriptPath : path.join(__dirname, scriptPath);
  return new Promise((resolve, reject) => {
    const proc = spawn(pythonCmd, [absScriptPath, ...args], {
      stdio: 'inherit',
      cwd: __dirname,
    });
    proc.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`Process exited with code ${code}`));
    });
    proc.on('error', reject);
  });
}

async function main() {
  console.log('\n Bạn muốn làm gì?\n');

  const { action } = await inquirer.prompt([
    {
      type: 'list',
      name: 'action',
      message: 'Chọn chức năng:',
      choices: CHOICES,
      pageSize: CHOICES.length,
      loop: true,
    },
  ]);

  if (action === 'exit') {
    console.log('Tạm biệt!\n');
    return;
  }

  const scriptDir = path.join(__dirname);

  switch (action) {
    case 'download':
      await runScript(path.join(scriptDir, 'download.js'));
      break;
    case 'downloadVideoOnly':
      await runScript(path.join(scriptDir, 'downloadVideoOnly.js'));
      break;
    case 'frames': {
      const videoPath = await selectVideoFile();
      if (videoPath) await runScript(path.join(scriptDir, 'cutScene.js'), [videoPath, '--frames', '20']);
      break;
    }
    case 'cut': {
      const videoPath = await selectVideoFile();
      if (videoPath) await runScript(path.join(scriptDir, 'cutScene.js'), [videoPath]);
      break;
    }
    case 'cutCuts': {
      const videoPath = await selectVideoFile();
      if (videoPath) await runScript(path.join(scriptDir, 'cutScene.js'), [videoPath, '--cuts']);
      break;
    }
    case 'joinFrames': {
      const baseName = await selectFrameSet();
      if (baseName) await runScript(path.join(scriptDir, 'cutScene.js'), ['--join-frames'], { JOIN_FRAME_BASE: baseName });
      break;
    }
    case 'modifyPixel': {
      const videoPath = await selectVideoFile();
      if (videoPath) await runScript(path.join(scriptDir, 'modifyPixel.js'), [], { MODIFY_VIDEO_PATH: videoPath });
      break;
    }
    case 'remake': {
      const videoPath = await selectVideoFile();
      if (videoPath) await runPythonScript(path.join(scriptDir, 'remake.py'), [videoPath]);
      break;
    }
    case 'remakeSubtle': {
      const videoPath = await selectVideoFile();
      if (videoPath) await runPythonScript(path.join(scriptDir, 'remake.py'), [videoPath, '--subtle']);
      break;
    }
    case 'edit': {
      const videoPath = await selectVideoFile();
      if (videoPath) await runScript(path.join(scriptDir, 'edit.js'), [videoPath], { EDIT_VIDEO_PATH: videoPath });
      break;
    }
    case 'addOverlay': {
      const videoPath = await selectVideoFile();
      if (videoPath) await runScript(path.join(scriptDir, 'addOverlay.js'), [videoPath], { ADD_VIDEO_PATH: videoPath });
      break;
    }
    case 'test': {
      const videoPath = await selectVideoFile();
      if (videoPath) await runPythonScript(path.join(scriptDir, 'test.py'), [videoPath]);
      break;
    }
    default:
      console.log('Lựa chọn không hợp lệ.');
  }

  console.log('\nNhấn Ctrl+C để thoát hoặc chạy lại: node index.js\n');
}

main().catch(err => {
  console.error('Lỗi:', err.message);
  process.exit(1);
});
