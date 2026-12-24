# 음성 게이트웨이

mac(Apple silicon)에서 음성 인식(whisper large-v3-turbo)과 합성(Qwen3-TTS 0.6B)만 한다. 명세: [`docs/spec/07-calls.md`](../docs/spec/07-calls.md).

## 설치

[uv](https://docs.astral.sh/uv/)가 있어야 한다. 이 폴더에서 돌린다.

```sh
uv venv -p 3.13 .venv
VIRTUAL_ENV=.venv uv pip install -r requirements-mac.txt
models="$HOME/.local/share/pickle-voice"
.venv/bin/hf download mlx-community/whisper-large-v3-turbo --local-dir "$models/stt"
.venv/bin/hf download mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-8bit --local-dir "$models/tts"
mkdir -p "$HOME/.config/pickle-voice"
(umask 077 && cp env.example "$HOME/.config/pickle-voice/env")
```

`env` 파일에 `VOICE_API_TOKEN`(`openssl rand -hex 32`), `VOICE_HOST`, `VOICE_STT_MODEL`, `VOICE_TTS_MODEL` 을 채운다. 서버의 `.env` 에는 같은 `VOICE_API_TOKEN` 과 `VOICE_API_URL=http://<VOICE_HOST>:11437` 을 넣는다.

`VOICE_HOST` 는 서버만 닿는 사설 주소다. `0.0.0.0` 은 쓰지 않는다.

## 띄우기

```sh
./run.sh
curl -H "Authorization: Bearer <VOICE_API_TOKEN>" http://<VOICE_HOST>:11437/v1/health
```

## 로그인 때 다시 뜨기

다른 라벨로 깔아 둔 Mac 은 다시 깔 때 그것을 먼저 내린다(같은 포트를 쓴다).

```sh
launchctl list | grep pickle-voice                       # 깔린 라벨 확인
launchctl bootout "gui/$(id -u)/<옛 라벨>"
rm "$HOME/Library/LaunchAgents/<옛 라벨>.plist"
```

그다음 새 라벨로 깐다.

```sh
mkdir -p "$HOME/Library/Logs/pickle-voice"
sed -e "s|__GATEWAY_DIR__|$PWD|g" -e "s|__LOG_FILE__|$HOME/Library/Logs/pickle-voice/gateway.log|g" \
  launchd/app.pickleclone.voice.plist > "$HOME/Library/LaunchAgents/app.pickleclone.voice.plist"
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/app.pickleclone.voice.plist"
```

`KeepAlive` 로 죽으면 다시 뜬다. 내릴 때:

```sh
launchctl bootout "gui/$(id -u)/app.pickleclone.voice"
```

저장소를 새로 받은 뒤에는 `VIRTUAL_ENV=.venv uv pip install -r requirements-mac.txt` 를 돌리고 `launchctl kickstart -k "gui/$(id -u)/app.pickleclone.voice"`.

## API

모든 요청에 `Authorization: Bearer <VOICE_API_TOKEN>`. `session` 은 통화 id(`[A-Za-z0-9_:-]`, 64자)다. 같은 `session` 의 인식 연결과 합성 요청은 자리 하나를 같이 쓰고, 다른 `session` 이 `VOICE_MAX_SESSIONS` 를 넘으면 429 다.

| 길 | 요청 | 응답 |
|---|---|---|
| `GET /v1/health` | | `{models: {stt, tts}, sessions, maxSessions, voices, ttsSampleRate}`. 모델은 `unloaded`·`loading`·`loaded`·`failed` |
| `POST /v1/load` | 본문 없음 = 인식만, `{"tts": true}` = 합성도 | 올려져 있으면 200, 올리는 중이면 202. 본문은 health 와 같다 |
| `WS /v1/stt?session=&lang=ko` | 아래 | 아래 |
| `POST /v1/tts` | `{session, text, voice?}`, `text` 1000자까지 | PCM s16le 모노 흐름, `X-Sample-Rate: 24000`. 중간에 실패하면 끝맺지 않고 끊는다 |

`/v1/stt`

| 방향 | 메시지 |
|---|---|
| 받음 | `{"type":"ready"}` — 모델이 올라온 뒤 |
| 보냄 | 바이너리: PCM s16le 16kHz 모노 |
| 보냄 | `{"type":"end"}` — 말 하나의 끝 |
| 보냄 | `{"type":"reset"}` — 모은 소리를 버린다 |
| 받음 | `{"type":"final","text":"…"}` — `end` 마다 하나. 0.1초 미만이면 빈 글. 말이 아니면 `{"type":"final","text":"","noSpeech":true}` |
| 받음 | `{"type":"error","code":"model_unavailable"\|"stt_failed"\|"bad_message"}` |

중간 글은 내지 않는다. 말 하나는 마지막 60초까지다.

말이 아닌 소리의 판정(`pickle_voice/speech.py`)은 `../server/apps/worker/assets/silero_vad.onnx` 를 쓴다. 판정기를 못 올리면 로그에 `load detector failed` 를 남기고 거르지 않는다.

모델은 열린 `session` 이 없고 마지막 사용에서 `VOICE_IDLE_UNLOAD_SECONDS`(600초)가 지나면 내린다. 합성은 `/v1/load` 나 첫 `/v1/tts` 때 올린다.

## 시험

모델 없이 돈다.

```sh
python3 -m venv .venv-test
.venv-test/bin/pip install -r requirements-test.txt
.venv-test/bin/pytest tests
```

실제 모델로 재기(mac, 1분 안). 말이 아닌 소리가 빈 글이 아니거나 말이 빈 글이면 실패한다.

```sh
VOICE_STT_MODEL="$HOME/.local/share/pickle-voice/stt" .venv/bin/python measure_nonspeech.py
```
