"""8kHz 인식 측정(명세 14 §18.3)의 소리 만들기와 채점. run.sh 가 부른다.

samples <폴더>: 문장 50개를 목소리 넷·빠르기 셋으로 만들고, 가짜 상대가 틀 8kHz 한 파일로 잇는다.
score <폴더>: 원본 16kHz 와 전화로 받은 16kHz 를 게이트웨이의 인식(SpeechGate + whisper)에 하나씩 넣어 항목별 정확도를 낸다.
"""

import json
import os
import re
import subprocess
import sys
import wave
from pathlib import Path

import numpy as np

RATE = 16_000
GAP = 2.5  # 말 사이의 침묵(초). 받은 소리는 이 가운데를 자른다.
TEMPOS = (0.85, 1.0, 1.2)
VOICES = ("say:Yuna", "qwen:sohee", "say:Reed (한국어(한국))", "say:Sandy (한국어(한국))")

SINO = "영 일 이 삼 사 오 육 칠 팔 구".split()
NATIVE_HOUR = "한 두 세 네 다섯 여섯 일곱 여덟 아홉 열 열한 열두".split()


def sino(n: int) -> str:
    tens, ones = divmod(n, 10)
    head = "" if not tens else ("" if tens == 1 else SINO[tens]) + "십"
    return head + (SINO[ones] if ones else "")


def num(n: int, *words: str) -> str:
    return rf"(?<!\d)(?:{'|'.join((str(n), *words))})"


def date(m: int, d: int) -> tuple:
    month = {6: "유", 10: "시"}.get(m, sino(m))
    return ("날짜", rf"{num(m, month)}월{num(d, sino(d))}일")


def day(word: str) -> tuple:
    return ("날짜", word)


def time(h: int, half: bool = False, ampm: str = "") -> tuple:
    body = rf"{num(h, NATIVE_HOUR[h - 1])}시" + (r"(?:반|30분|삼십분)" if half else "")
    return ("시간", (ampm + r".{0,2}" if ampm else "") + body)


def people(n: int, *words: str) -> tuple:
    return ("인원", rf"{num(n, NATIVE_HOUR[n - 1], *words)}(?:명|분|사람|인)")


def price(digits: str, *words: str) -> tuple:
    return ("가격", "|".join((digits, *words)))


def name(text: str) -> tuple:
    return ("이름", text)


def yes(pattern: str) -> tuple:
    return ("긍정/부정", pattern)


no = yes

SENTENCES = (
    ("네, 1월 9일 토요일 오후 3시에 가능해요.", [date(1, 9), time(3, ampm="오후"), yes(r"(?<!불)가능해")]),
    ("아니요, 그날은 예약이 안 돼요.", [no(r"아니.*안(?:돼|되|됩)")]),
    ("두 명이면 저녁 7시에 자리가 있어요.", [people(2), time(7), yes(r"있어|있습")]),
    ("죄송한데 그 시간은 다 찼어요.", [no(r"(?:다|모두)(?:찼|찾)")]),
    ("김민준 님 이름으로 예약해 드릴게요.", [name("김민준"), yes(r"예약해드")]),
    ("가격은 한 분에 만 오천 원이에요.", [price("15,?000", "1만5,?000", "만오천"), people(1, "일")]),
    ("네, 네 분 예약 확인됐습니다.", [people(4), yes(r"확인(?:됐|되|했)")]),
    ("1월 15일은 저희가 쉬는 날이에요.", [date(1, 15), no(r"쉬는")]),
    ("오전 11시 반은 어떠세요?", [time(11, half=True, ampm="오전")]),
    ("이서연 님, 1월 20일 2시 맞으시죠?", [name("이서연"), date(1, 20), time(2)]),
    ("네, 맞아요. 그렇게 해 드릴게요.", [yes(r"맞아|맞습"), yes(r"해드릴")]),
    ("아니요, 여덟 명은 받기 어려워요.", [people(8), no(r"어려")]),
    ("예약금은 2만 원 먼저 주셔야 돼요.", [price("2만", "20,?000", "이만")]),
    ("내일 점심 12시에는 가능합니다.", [day("내일"), time(12), yes(r"(?<!불)가능")]),
    ("모레 저녁 6시 반으로 바꿔 드렸어요.", [day("모레"), time(6, half=True), yes(r"바꿔드렸|바꿔드렷")]),
    ("취소는 안 되고 변경만 됩니다.", [no(r"안(?:되|돼)"), yes(r"변경만(?:됩|돼|되|가능)")]),
    ("박지훈 고객님 예약 취소됐습니다.", [name("박지훈"), yes(r"취소(?:됐|되)")]),
    ("다음 주 화요일 4시는 괜찮아요.", [day("화요일"), time(4), yes(r"괜찮")]),
    ("2월 3일 오전 10시에 오시면 돼요.", [date(2, 3), time(10, ampm="오전"), yes(r"(?<!안)(?:돼|되|됩)")]),
    ("그날은 다섯 명까지만 가능해요.", [people(5), yes(r"(?<!불)가능")]),
    ("커트는 2만 5천 원, 펌은 8만 원이에요.", [price("25,?000", "2만5,?000", "2만5천", "이만오천"), price("8만", "80,?000", "팔만")]),
    ("아니요, 잘못 거셨어요.", [no(r"잘못")]),
    ("최수아 님 연락처 남겨 주시겠어요?", [name("최수아")]),
    ("오후 1시 말고 2시는 어때요?", [time(1, ampm="오후"), time(2)]),
    ("네, 좋습니다. 그때 뵐게요.", [yes(r"좋습|좋아")]),
    ("안 됩니다. 당일 예약은 안 받아요.", [no(r"안(?:됩|돼|되)"), no(r"안받")]),
    ("1월 31일 일요일은 영업해요.", [date(1, 31), yes(r"(?<!안)영업(?:해|합)")]),
    ("세 분이면 9시밖에 없어요.", [people(3), time(9), no(r"없어|없습")]),
    ("정하은 이름으로 잡아 놨어요.", [name("정하은"), yes(r"잡아(?:놨|났|놓)")]),
    ("총 4만 8천 원입니다.", [price("48,?000", "4만8,?000", "4만8천", "사만팔천")]),
    ("3월 1일은 공휴일이라 문 닫아요.", [date(3, 1), no(r"닫")]),
    ("네, 가능해요. 몇 시가 좋으세요?", [yes(r"(?<!불)가능해")]),
    ("6시는 안 되고 8시 반은 돼요.", [time(6), no(r"안(?:되|돼)"), time(8, half=True)]),
    ("강도윤 님, 두 분 맞으세요?", [name("강도윤"), people(2)]),
    ("그건 어렵겠는데요.", [no(r"어렵")]),
    ("예, 그렇게 하세요.", [yes(r"^(?:예|네|에).*하세요|그렇게하")]),
    ("이번 주 금요일 저녁 7시 반 어떠세요?", [day("금요일"), time(7, half=True)]),
    ("일곱 명이면 방으로 안내해 드릴게요.", [people(7), yes(r"안내해")]),
    ("1인당 3만 원부터예요.", [price("3만", "30,?000", "삼만"), people(1, "일")]),
    ("아니요, 오늘은 마감됐어요.", [day("오늘"), no(r"마감")]),
    ("윤채원 고객님 맞으시면 네라고 해 주세요.", [name("윤채원")]),
    ("4월 12일 오후 5시로 확정했습니다.", [date(4, 12), time(5, ampm="오후"), yes(r"확정(?:했|됐|되)")]),
    ("여섯 분은 두 테이블로 나눠 앉으셔야 해요.", [people(6)]),
    ("주차는 무료예요. 걱정 마세요.", [yes(r"무료")]),
    ("임재현 선생님 진료는 11시부터예요.", [name("임재현"), time(11)]),
    ("그 날짜에는 자리가 없습니다.", [no(r"없")]),
    ("네, 알겠습니다. 전해 드릴게요.", [yes(r"알겠"), yes(r"전해")]),
    ("추가 요금은 5천 원 있어요.", [price("5,?000", "5천", "오천"), yes(r"있어|있습")]),
    ("12월 30일은 오후 4시까지만 해요.", [date(12, 30), time(4, ampm="오후")]),
    ("한지민 님 예약은 확인이 안 되는데요.", [name("한지민"), no(r"안(?:되|돼|됩)")]),
)
assert len(SENTENCES) == 50


NATURAL = VOICES[:2]  # 나머지 둘은 기계음이라 원본도 잘 못 알아듣는다. 표를 따로 낸다.


def samples_list():
    for i, (text, _) in enumerate(SENTENCES):
        for v, voice in enumerate(VOICES):
            yield f"{i:02d}-{v}", i, voice, text, TEMPOS[(i + v) % len(TEMPOS)]


def bare(text: str) -> str:
    """띄어쓰기와 문장 부호를 없앤다. 숫자 안의 쉼표는 남긴다."""
    return re.sub(r"(?<!\d),|,(?!\d)|[^\w,]+", "", text)


def read_wav(path) -> np.ndarray:
    with wave.open(str(path)) as f:
        return np.frombuffer(f.readframes(f.getnframes()), "<i2")


def write_wav(path, pcm: np.ndarray, rate: int) -> None:
    with wave.open(str(path), "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(rate)
        f.writeframes(pcm.astype("<i2").tobytes())


def ffmpeg(*args) -> None:
    subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-y", *map(str, args)], check=True)


def trim(pcm: np.ndarray) -> np.ndarray:
    """말의 앞뒤를 voice 의 말 자르기와 비슷하게 둔다(앞 0.3초, 뒤 0.6초)."""
    loud = np.flatnonzero(np.abs(pcm.astype(np.int32)) > 300)
    if not len(loud):
        return pcm[:0]
    lead, tail = int(0.3 * RATE), int(0.6 * RATE)
    padded = np.concatenate([np.zeros(lead, np.int16), pcm[loud[0] : loud[-1] + 1], np.zeros(tail, np.int16)])
    return padded


def samples(work: Path) -> None:
    from mlx_audio.tts.utils import load_model

    orig = work / "orig"
    orig.mkdir(exist_ok=True)
    qwen = load_model(os.environ["VOICE_TTS_MODEL"])
    for key, _, voice, text, tempo in samples_list():
        out = orig / f"{key}.wav"
        if out.exists():
            continue
        engine, speaker = voice.split(":", 1)
        raw = work / ("raw.aiff" if engine == "say" else "raw.wav")
        if engine == "say":
            subprocess.run(["say", "-v", speaker, "-o", str(raw), text], check=True)
        else:
            parts = qwen.generate_custom_voice(text, speaker=speaker, language="korean")
            audio = np.concatenate([np.array(p.audio, dtype=np.float32).reshape(-1) for p in parts])
            write_wav(raw, np.clip(audio, -1, 1) * 32767, qwen.sample_rate)
        ffmpeg("-i", raw, "-af", f"atempo={tempo}", "-ar", RATE, "-ac", 1, "-c:a", "pcm_s16le", out)
        write_wav(out, trim(read_wav(out)), RATE)

    gap = np.zeros(int(GAP * RATE), np.int16)
    parts, spans, at = [gap], [], len(gap)
    for key, *_ in samples_list():
        pcm = read_wav(orig / f"{key}.wav")
        spans.append((key, at, at + len(pcm)))
        parts += [pcm, gap]
        at += len(pcm) + len(gap)
    write_wav(work / "all16.wav", np.concatenate(parts), RATE)
    ffmpeg("-i", work / "all16.wav", "-ar", 8000, "-ac", 1, "-c:a", "pcm_s16le", work / "audio" / "all.wav")
    (work / "layout.json").write_text(json.dumps({"seconds": at / RATE, "spans": spans}))


def split(work: Path) -> dict:
    """받은 소리를 보낸 자리대로 자른다. 첫 말의 시작으로 어긋남을 맞추고, 말마다 침묵 가운데에서 끊는다."""
    spans = json.loads((work / "layout.json").read_text())["spans"]
    got = np.frombuffer((work / "received.pcm").read_bytes(), "<i2")
    sent = read_wav(work / "all16.wav")
    onset = lambda x: int(np.flatnonzero(np.abs(x.astype(np.int32)) > 300)[0])
    shift = onset(got) - onset(sent)
    half = int(GAP * RATE / 2)
    out = {}
    for key, start, end in spans:
        piece = got[max(start + shift - half, 0) : end + shift + half]
        # 자른 자리가 침묵이 아니면 어긋난 것이다.
        edges = np.concatenate([piece[: RATE // 5], piece[-RATE // 5 :]])
        if np.abs(edges.astype(np.int32)).max(initial=0) > 600:
            raise SystemExit(f"받은 소리가 어긋났다: {key}")
        out[key] = trim(piece)
    return out


def score(work: Path) -> None:
    from pickle_voice.__main__ import engines
    from pickle_voice.speech import SpeechGate

    saved = work / "texts.json"
    if saved.exists():
        texts = json.loads(saved.read_text())
    else:
        stt, _ = engines(os.environ)
        gate = SpeechGate(stt)
        gate.load()
        phone = split(work)
        texts = {}
        for key, *_ in samples_list():
            texts[key] = [
                gate.transcribe(pcm.tobytes(), "ko") or ""
                for pcm in (read_wav(work / "orig" / f"{key}.wav"), phone[key])
            ]
        saved.write_text(json.dumps(texts, ensure_ascii=False, indent=0))

    rows, misses = [], []  # (목소리, 항목, (원본 맞음, 전화 맞음))
    for key, i, voice, text, tempo in samples_list():
        for kind, pattern in SENTENCES[i][1]:
            ok = [bool(re.search(pattern, bare(heard))) for heard in texts[key]]
            rows.append((voice, kind, ok))
            for side, heard in enumerate(texts[key]):
                if not ok[side]:
                    misses.append(f"{key} {['원본', '전화'][side]} {kind} {voice.split(':')[1].split()[0]} x{tempo}: 「{text}」 → 「{heard.strip()}」")

    def rate(picked, side) -> float:
        return sum(ok[side] for _, _, ok in picked) / len(picked) * 100

    print("\n".join(misses))
    for title, voices in (("전체", VOICES), ("자연스러운 목소리", NATURAL)):
        print(f"\n{title}\n| 항목 | 수 | 원본 16kHz | 전화 8kHz | 차이 | 판정 |\n|---|---|---|---|---|---|")
        for kind in dict.fromkeys(kind for _, kind, _ in rows):
            picked = [r for r in rows if r[1] == kind and r[0] in voices]
            a, b = rate(picked, 0), rate(picked, 1)
            judged = kind in ("날짜", "시간", "인원", "긍정/부정")
            verdict = ("통과" if b >= 95 and a - b <= 5 else "미달") if judged else "참고"
            print(f"| {kind} | {len(picked)} | {a:.1f}% | {b:.1f}% | {b - a:+.1f}%p | {verdict} |")
    print("\n| 목소리 | 원본 | 전화 |\n|---|---|---|")
    for voice in VOICES:
        picked = [r for r in rows if r[0] == voice]
        print(f"| {voice} | {rate(picked, 0):.1f}% | {rate(picked, 1):.1f}% |")


def check() -> None:
    """채점 규칙은 보낸 글 자체를 모두 맞다고 해야 한다."""
    bad = [(text, kind, p) for text, items in SENTENCES for kind, p in items if not re.search(p, bare(text))]
    if bad:
        raise SystemExit(f"채점 규칙 오류: {bad}")


if __name__ == "__main__":
    check()
    if sys.argv[1] in ("samples", "score"):
        {"samples": samples, "score": score}[sys.argv[1]](Path(sys.argv[2]))
