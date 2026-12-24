import numpy as np

from pickle_voice.__main__ import engines
from pickle_voice.engines_cpu import SupertonicTts, sentences, to_pcm


def tone(hz, rate, seconds=0.1):
    return 0.5 * np.sin(2 * np.pi * hz * np.arange(int(rate * seconds)) / rate)


def peak(pcm):
    return np.abs(np.frombuffer(pcm, "<i2")).max() / 32767


def test_sentences_split_at_end_marks_only():
    assert sentences(" 네. 3.5시로 할까요?  좋아요 ") == ["네.", "3.5시로 할까요?", "좋아요"]
    assert sentences("   ") == []


def test_resample_keeps_length_and_drops_what_would_fold():
    pcm = to_pcm(tone(1_000, 44_100), 44_100, 24_000)
    assert len(pcm) == 2 * 2_400
    assert 0.45 < peak(pcm) < 0.55
    assert peak(to_pcm(tone(18_000, 44_100), 44_100, 24_000)) < 0.05


def test_tts_streams_one_piece_per_sentence_at_the_gateway_rate():
    class Model:
        sample_rate = 44_100

        def get_voice_style(self, name):
            return name

        def synthesize(self, text, style, lang):
            return tone(500, self.sample_rate)[None], None

    tts = SupertonicTts("unused", 1)
    tts._loaded = Model()
    assert [len(part) for part in tts.stream("하나. 둘.", "F1")] == [4_800, 4_800]


def test_cpu_engine_is_chosen_by_env():
    stt, tts = engines({"VOICE_ENGINE": "cpu", "VOICE_TTS_MODEL": "/models/tts", "VOICE_CPU_THREADS": "2"})
    assert (stt.threads, tts.model, tts.sample_rate) == (2, "/models/tts", 24_000)
