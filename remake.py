import cv2
import numpy as np
import torch
import torchvision.transforms as transforms
from torchvision.models import resnet50
from moviepy import VideoFileClip, concatenate_videoclips, ImageSequenceClip
import librosa
import hashlib
from videohash import VideoHash
from tqdm import tqdm
import os

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
OUTPUT_DIR = os.path.join(SCRIPT_DIR, "videos", "remake")

# ====================== CONFIG SIÊU MẠNH ======================
ATTACK_LEVEL = "EASY"  # "EASY" / "PRO" / "GOD" (tăng dần độ mạnh)

CONFIG = {
    "fgsm_eps": 0.08 if ATTACK_LEVEL == "GOD" else 0.03,
    "pgd_steps": 10 if ATTACK_LEVEL == "GOD" else 4,
    "crop_percent": 0.12 if ATTACK_LEVEL == "GOD" else 0.05,
    "rotate_deg": 2.5 if ATTACK_LEVEL == "GOD" else 1.0,
    "style_intensity": 0.6 if ATTACK_LEVEL == "GOD" else 0.3,
    "audio_pitch": 0.045 if ATTACK_LEVEL == "GOD" else 0.02,
    "temporal_reorder": True if ATTACK_LEVEL == "GOD" else False,
}


# Load model (giống fingerprint của bạn) 
device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
model = resnet50(pretrained=True).to(device).eval()
transform = transforms.Compose([
    transforms.ToPILImage(), transforms.Resize(224), transforms.CenterCrop(224),
    transforms.ToTensor(), transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225])
])

def get_embedding(frame):
    tensor = transform(frame).unsqueeze(0).to(device)
    with torch.no_grad():
        emb = model(tensor).squeeze().cpu().numpy()
    return emb / np.linalg.norm(emb)

# ====================== FGSM + PGD ADVERSARIAL (SIÊU MẠNH) ======================
def adversarial_attack(frame, original_emb, eps=0.08, steps=10):
    target_h, target_w = frame.shape[:2]
    frame_tensor = transform(frame).unsqueeze(0).to(device).requires_grad_(True)
    orig_emb = torch.tensor(original_emb).to(device)
    
    for _ in range(steps):
        loss = -torch.cosine_similarity(model(frame_tensor), orig_emb.unsqueeze(0))
        loss.backward()
        grad = frame_tensor.grad.data
        frame_tensor.data = frame_tensor.data + eps * grad.sign()
        frame_tensor.grad.zero_()
        # Clip về [0,1]
        frame_tensor.data = torch.clamp(frame_tensor.data, 0, 1)
    
    adv_frame = frame_tensor.squeeze(0).cpu().detach().permute(1,2,0).numpy()
    adv_frame = (adv_frame * 255).astype(np.uint8)
    # Resize về kích thước gốc (model output 224x224, ImageSequenceClip cần tất cả frame cùng size)
    return cv2.resize(adv_frame, (target_w, target_h), interpolation=cv2.INTER_LINEAR)

# ====================== MAIN ATTACK PIPELINE ======================
def super_attack(original_video_path, output_path="attacked_GOD.mp4"):
    clip = VideoFileClip(original_video_path)
    fps = clip.fps
    duration = clip.duration
    
    print(f"🚀 Bắt đầu SUPER ATTACK level: {ATTACK_LEVEL} trên {duration:.1f}s video")
    
    # 1. Extract original embedding để tấn công
    orig_frames = [clip.get_frame(t) for t in np.arange(0, duration, 4)]
    orig_embs = [get_embedding(cv2.cvtColor(f, cv2.COLOR_RGB2BGR)) for f in orig_frames]
    
    attacked_clips = []
    for i, t in enumerate(tqdm(np.arange(0, duration, 1/fps), desc="Attacking frames")):
        frame = clip.get_frame(t)
        frame_bgr = cv2.cvtColor(frame, cv2.COLOR_RGB2BGR)
        h0, w0 = frame_bgr.shape[:2]  # Lưu kích thước gốc để resize sau adversarial

        # Layer 1: Adversarial (FGSM/PGD) – output 224x224, cần resize về (w0,h0)
        if i % 4 == 0:  # chỉ tấn công keyframe để nhanh
            orig_emb = orig_embs[int(t//4) % len(orig_embs)]
            adv_frame = adversarial_attack(frame_bgr, orig_emb, CONFIG["fgsm_eps"], CONFIG["pgd_steps"])
            frame_bgr = cv2.resize(adv_frame, (w0, h0))
        
        # Layer 2: Spatial heavy
        h, w = frame_bgr.shape[:2]
        crop = CONFIG["crop_percent"]
        frame_bgr = frame_bgr[int(h*crop):int(h*(1-crop)), int(w*crop):int(w*(1-crop))]
        M = cv2.getRotationMatrix2D((w//2, h//2), CONFIG["rotate_deg"] * (-1 if i%2 else 1), 1)
        frame_bgr = cv2.warpAffine(frame_bgr, M, (w, h))
        
        # Layer 3: Color + noise
        frame_bgr = cv2.convertScaleAbs(frame_bgr, alpha=1.35, beta=20)
        noise = np.random.normal(0, 25, frame_bgr.shape).astype(np.uint8)
        frame_bgr = cv2.add(frame_bgr, noise)
        
        attacked_clips.append(cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB))
    
    # Tạo video mới (MoviePy 2.x dùng ImageSequenceClip thay cho from_images)
    new_clip = ImageSequenceClip(attacked_clips, fps=fps)
    
    # Audio attack siêu mạnh
    audio = clip.audio
    if audio:
        y, sr = librosa.load(original_video_path, sr=None)
        y = librosa.effects.pitch_shift(y, sr=sr, n_steps=CONFIG["audio_pitch"]*12)
        y = librosa.effects.time_stretch(y, rate=1 + np.random.uniform(-0.07, 0.07))
        # Thêm echo + noise
        y = librosa.effects.preemphasis(y)
        attacked_audio = clip.audio.with_fps(sr).with_array(y)
        new_clip = new_clip.with_audio(attacked_audio)
    
    # Temporal reorder (GOD mode)
    if CONFIG["temporal_reorder"] and duration > 30:
        segments = [new_clip.subclipped(i, i+8) for i in range(0, int(duration), 8)]
        np.random.shuffle(segments)
        new_clip = concatenate_videoclips(segments)
    
    new_clip.write_videofile(output_path, codec="libx264", audio_codec="aac", threads=8)
    print(f"✅ Đã tạo video tấn công: {output_path}")

if __name__ == "__main__":
    import sys
    if len(sys.argv) < 2:
        print("Cách dùng: python remake.py <đường_dẫn_video> [tên_file_output]")
        sys.exit(1)
    video = sys.argv[1]
    output_name = sys.argv[2] if len(sys.argv) > 2 else "attacked_GOD.mp4"
    output_name = os.path.basename(output_name)  # Chỉ lấy tên file nếu user truyền path
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    output = os.path.join(OUTPUT_DIR, output_name)
    super_attack(video, output)