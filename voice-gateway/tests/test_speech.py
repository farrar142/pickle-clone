import pytest

from pickle_voice.speech import SpeechGate, has_speech, is_invented, measure


class Engine:
    def __init__(self, text):
        self.text, self.calls = text, 0

    def load(self):
        pass

    def unload(self):
        pass

    def transcribe(self, pcm, lang):
        self.calls += 1
        return self.text


def gate(text, probs):
    engine = Engine(text)
    wrapped = SpeechGate(engine, lambda: lambda pcm: probs)
    wrapped.load()
    return engine, wrapped


def voiced(windows):
    return [0.1] * 5 + [0.9] * windows + [0.1] * 5


def test_measure_counts_the_longest_run_and_all_voiced_time():
    assert measure([0.9, 0.1, 0.9, 0.9, 0.9, 0.1]) == (3, 128)
    assert not has_speech(measure([0.9, 0.1, 0.9])[0])


@pytest.mark.parametrize("windows", [0, 1])
def test_silence_and_noise_are_blank_without_asking_the_engine(windows):
    engine, wrapped = gate("감사합니다.", voiced(windows))
    assert wrapped.transcribe(b"", "ko") is None
    assert engine.calls == 0


@pytest.mark.parametrize("text", ["네.", "응", "어", "내일 세 시에 예약해 줘", "아니"])
def test_short_answers_and_sentences_pass_through(text):
    assert gate(text, voiced(5))[1].transcribe(b"", "ko") == text


@pytest.mark.parametrize("text", ["감사합니다.", " 다음 영상에서 만나요.", "와우 와우 와우"])
def test_an_invented_sentence_needs_both_the_text_and_too_little_speech(text):
    assert gate(text, voiced(3))[1].transcribe(b"", "ko") is None
    # 말소리가 낱말만큼 있었으면 못 알아들은 말이다(서버가 「잘 안 들려요」 횟수에 센다).
    assert gate(text, voiced(10))[1].transcribe(b"", "ko") == ""
    assert gate(text, voiced(23))[1].transcribe(b"", "ko") == text
    assert not is_invented("그래 고마워", 96)


def test_without_a_detector_it_transcribes_as_before():
    def broken():
        raise ImportError("onnxruntime")

    wrapped = SpeechGate(Engine("감사합니다."), broken)
    wrapped.load()
    assert wrapped.transcribe(b"", "ko") == "감사합니다."
