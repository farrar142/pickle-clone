"""가짜 상대의 말(sounds/*.wav)을 만든다. Apple silicon 의 mlx-audio 와 ffmpeg 가 필요하다.

  VOICE_TTS_MODEL=<Qwen3-TTS CustomVoice 폴더나 Hugging Face 이름> python make_audio.py <출력 폴더> [이름…]
"""

import os
import subprocess
import sys
from pathlib import Path

import numpy as np

SENTENCES = {
    "greeting": "네, 여보세요. 가짜 식당입니다.",
    "announcement": "안녕하세요. 가짜 식당입니다. 영업시간은 오전 열한 시부터 오후 아홉 시까지입니다. 예약은 일 번, 위치 안내는 이 번, 직원 연결은 영 번을 눌러 주세요.",
    "yes": "네, 좋습니다.",
    "voicemail": "지금은 전화를 받을 수 없습니다. 삐 소리 뒤에 메시지를 남겨 주세요.",
    "shop": "네, 가짜 식당입니다.",
    "go": "네, 말씀하세요.",
    "ok": "네, 가능합니다.",
    "right": "네, 맞아요.",
    "other_time": "그 시간은 다 찼어요. 저녁 여덟 시는 어떠세요?",
    "hold": "아, 잠시만요.",
    "full": "죄송하지만 그날은 예약이 어렵습니다.",
    "refuse": "인공지능 전화는 받지 않아요. 다시 전화하지 마세요.",
    "full_again": "죄송해요, 다른 시간도 예약이 어려워요.",
    "hours": "네, 일요일에도 열어요. 오전 열한 시부터 저녁 아홉 시까지예요.",
    "baby_chair": "아기 의자 필요하세요?",
}
# 받아쓰기에서 뜻이 달라진 문장만 씨앗을 바꿔 다시 만든다.
SEEDS: dict[str, int] = {}
VOICE = "sohee"
FRAME = 0.02  # 초
# worker 는 0.6초 조용하면 말이 끝난 것으로 본다. 문장 사이가 그보다 길면 한 말이 둘로 갈린다.
MAX_PAUSE = 0.4


def tighten(audio: np.ndarray, rate: int) -> np.ndarray:
    """앞뒤 침묵을 잘라 내고 말 사이의 침묵을 MAX_PAUSE 로 줄인다."""
    size = int(FRAME * rate)
    frames = [audio[i : i + size] for i in range(0, len(audio), size)]
    loud = [np.sqrt(np.mean(f**2)) > 0.01 for f in frames]
    first, last = loud.index(True), len(loud) - 1 - loud[::-1].index(True)
    kept, quiet = [], 0
    for i in range(max(first - 3, 0), min(last + 8, len(frames))):
        quiet = 0 if loud[i] else quiet + 1
        if quiet <= MAX_PAUSE / FRAME:
            kept.append(frames[i])
    return np.concatenate(kept)


def main(out: Path, names: list[str]) -> None:
    import mlx.core as mx
    from mlx_audio.tts.utils import load_model

    out.mkdir(parents=True, exist_ok=True)
    model = load_model(os.environ["VOICE_TTS_MODEL"])
    for name in names or SENTENCES:
        mx.random.seed(SEEDS.get(name, 1))
        parts = model.generate_custom_voice(SENTENCES[name], speaker=VOICE, language="korean")
        audio = np.concatenate([np.array(p.audio, dtype=np.float32).reshape(-1) for p in parts])
        audio = tighten(audio, model.sample_rate)
        audio *= 0.7 / np.abs(audio).max()
        subprocess.run(
            ["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-f", "f32le", "-ar", str(model.sample_rate), "-ac", "1", "-i", "-",
             "-ar", "8000", "-c:a", "pcm_s16le", "-map_metadata", "-1", "-fflags", "+bitexact", str(out / f"{name}.wav")],
            input=audio.astype("<f4").tobytes(),
            check=True,
        )
    # 음성 사서함의 삐 소리.
    subprocess.run(
        ["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=1000:sample_rate=8000:duration=0.5",
         "-af", "volume=5.6", "-c:a", "pcm_s16le", "-fflags", "+bitexact", str(out / "beep.wav")],
        check=True,
    )


if __name__ == "__main__":
    main(Path(sys.argv[1]), sys.argv[2:])
