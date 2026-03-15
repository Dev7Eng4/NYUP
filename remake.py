import cv2
import numpy as np
import torch
import torchvision.transforms as transforms
from torchvision.models import resnet50
from moviepy import VideoFileClip, concatenate_videoclips, ImageSequenceClip, AudioFileClip
import librosa
import soundfile as sf
import tempfile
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

# CONFIG cho subtle attack (tinh tế, video vẫn xem bình thường)
SUBTLE_CONFIG = {
    "crop_percent": 0.06,
    "zoom_factor": 1.06,
    "rotate_deg": 1.0,
    "contrast": 1.12,
    "saturation": 1.15,
    "brightness": 1.05,
    "grain_sigma": 12,
    "audio_pitch_shift": 3.0,
    "overlay_opacity": 0.18,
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


# ====================== SUBTLE ATTACK (tinh tế, video vẫn xem bình thường) ======================
def subtle_attack(input_path, output_path="subtle_attacked.mp4"):
    clip = VideoFileClip(input_path)
    duration = clip.duration
    fps = clip.fps
    cfg = SUBTLE_CONFIG

    print("Bắt đầu subtle attack – video vẫn xem bình thường")

    def process_frame(get_frame, t):
        frame = get_frame(t)
        h, w = frame.shape[:2]
        crop = int(h * cfg["crop_percent"])
        cropped = frame[crop:h-crop, crop:w-crop]
        zoomed = cv2.resize(cropped, None, fx=cfg["zoom_factor"], fy=cfg["zoom_factor"])
        angle = np.random.uniform(-cfg["rotate_deg"], cfg["rotate_deg"])
        M = cv2.getRotationMatrix2D((zoomed.shape[1]/2, zoomed.shape[0]/2), angle, 1)
        rotated = cv2.warpAffine(zoomed, M, (w, h), borderMode=cv2.BORDER_REPLICATE)
        rotated = cv2.convertScaleAbs(rotated,
            alpha=cfg["contrast"] * cfg["saturation"],
            beta=(cfg["brightness"]-1)*128)
        noise = np.random.normal(0, cfg["grain_sigma"], rotated.shape).astype(np.int16)
        grain_frame = np.clip(rotated.astype(np.int16) + noise, 0, 255).astype(np.uint8)
        return grain_frame

    attacked_video = clip.transform(process_frame)

    segments = []
    t = 0
    while t < duration:
        seg_dur = np.random.uniform(4, 10)
        seg = attacked_video.subclipped(t, min(t + seg_dur, duration))
        segments.append(seg)
        t += seg_dur
    final_video = concatenate_videoclips(segments)

    def overlay_txt(get_frame, t):
        frame = get_frame(t)
        h_frame = frame.shape[0]
        cv2.putText(frame, "Test Subtle Edit", (50, h_frame-50),
                    cv2.FONT_HERSHEY_SIMPLEX, 1, (255, 255, 255), 2)
        return frame
    final_video = final_video.transform(overlay_txt)

    if clip.audio:
        with tempfile.TemporaryDirectory() as tmp:
            audio_path = os.path.join(tmp, "audio.wav")
            clip.audio.write_audiofile(audio_path, fps=44100)
            y, sr = librosa.load(audio_path, sr=None)
            y_shift = librosa.effects.pitch_shift(y=y, sr=sr, n_steps=cfg["audio_pitch_shift"])
            y_final = y_shift * (1 + np.random.uniform(-0.08, 0.08))
            attacked_audio_path = os.path.join(tmp, "attacked_audio.wav")
            sf.write(attacked_audio_path, y_final, sr)
            audio_clip = AudioFileClip(attacked_audio_path)
            final_clip = final_video.with_audio(audio_clip)
            final_clip.write_videofile(output_path, codec="libx264", audio_codec="aac", bitrate="8000k", threads=6)
    else:
        final_video.write_videofile(output_path, codec="libx264", threads=6)

    print(f"✅ Hoàn tất subtle attack: {output_path}")
    print("→ Video vẫn xem mượt, chất lượng cao, chỉ thay đổi tinh tế")


if __name__ == "__main__":
    import sys
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    flags = [a for a in sys.argv[1:] if a.startswith("--")]
    use_subtle = "--subtle" in flags

    if len(args) < 1:
        print("Cách dùng: python remake.py <đường_dẫn_video> [tên_file_output] [--subtle]")
        print("  --subtle  : Chế độ tinh tế (video vẫn xem bình thường)")
        sys.exit(1)
    video = args[0]
    output_name = args[1] if len(args) > 1 else ("subtle_attacked.mp4" if use_subtle else "attacked_GOD.mp4")
    output_name = os.path.basename(output_name)
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    output = os.path.join(OUTPUT_DIR, output_name)

    if use_subtle:
        subtle_attack(video, output)
    else:
        super_attack(video, output)