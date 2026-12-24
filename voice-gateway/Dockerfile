# 윈도우·리눅스에서 도는 CPU 음성 관문(voice-gateway/README.md 「컨테이너」). 짓는 자리는 저장소 뿌리다.
#   docker build -f voice-gateway/Dockerfile -t pickle-voice-cpu .
FROM mirror.gcr.io/library/python:3.13-slim@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f AS base
WORKDIR /app/voice-gateway
COPY voice-gateway/requirements.txt voice-gateway/requirements-cpu.txt ./
RUN pip install --no-cache-dir --disable-pip-version-check -r requirements-cpu.txt

# 모델은 지을 때 받아 이미지에 담는다. 띄운 뒤에는 바깥에 묻지 않는다.
FROM base AS models
ARG VOICE_STT_REPO=Systran/faster-whisper-small
ARG VOICE_STT_REVISION=536b0662742c02347bc0e980a01041f333bce120
RUN hf download "$VOICE_STT_REPO" --revision "$VOICE_STT_REVISION" --local-dir /models/stt \
 && hf download Supertone/supertonic-3 --revision 3cadd1ee6394adea1bd021217a0e650ede09a323 --local-dir /models/tts \
      --include 'onnx/*' --include 'voice_styles/*' --include LICENSE --include config.json \
 && rm -rf /models/stt/.cache /models/tts/.cache

FROM base
COPY --from=models /models /models
COPY voice-gateway/pickle_voice pickle_voice
COPY voice-gateway/measure_nonspeech.py ./
COPY server/apps/worker/assets/silero_vad.onnx /app/server/apps/worker/assets/
ENV VOICE_ENGINE=cpu VOICE_STT_MODEL=/models/stt VOICE_TTS_MODEL=/models/tts VOICE_HOST=0.0.0.0 \
    HF_HUB_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 ORT_DISABLE_TELEMETRY=1 PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
USER nobody
EXPOSE 11437
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s CMD ["python", "-c", "import os,urllib.request as u; u.urlopen(u.Request('http://127.0.0.1:%s/v1/health' % os.environ.get('VOICE_PORT', '11437'), headers={'Authorization': 'Bearer ' + os.environ['VOICE_API_TOKEN']}), timeout=2)"]
CMD ["python", "-m", "pickle_voice"]
