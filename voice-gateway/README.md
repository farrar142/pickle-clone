# 음성 게이트웨이

음성 인식과 합성만 한다. 두 가지 방식으로 실행한다. 명세: [`docs/spec/07-calls.md`](../docs/spec/07-calls.md).

| | 인식 | 합성 |
|---|---|---|
| [컨테이너](#컨테이너윈도우리눅스) — 윈도우·리눅스, CPU | whisper small(faster-whisper) | Supertonic 3 |
| [mac](#설치mac-apple-silicon) — Apple silicon | whisper large-v3-turbo | Qwen3-TTS 0.6B |

## 컨테이너(윈도우·리눅스)

저장소 루트에서 빌드한다. 모델(약 0.9GB)은 빌드할 때 받아 이미지에 담고, 실행 중에는 외부에 접속하지 않는다.

```sh
docker build -f voice-gateway/Dockerfile -t pickle-voice-cpu .
docker run -d --name pickle-voice -e VOICE_API_TOKEN=<긴 무작위 값> -p 127.0.0.1:11437:11437 pickle-voice-cpu
```

서버와 함께는 `docker-compose.voice.yml` 의 `voice-cpu` 프로필로 실행한다. `.env` 에 아래를 더한다(프로필이 이미 있으면 쉼표로 잇는다).

```
COMPOSE_PROFILES=voice-cpu
VOICE_API_URL=http://voice-cpu:11437
VOICE_API_TOKEN=<긴 무작위 값>
VOICE_TTS_PROVIDER=mac
```

| env | 뜻 |
|---|---|
| `VOICE_API_TOKEN` | 필수 |
| `VOICE_CPU_THREADS` | 인식·합성에 쓸 스레드(기본 4) |
| `VOICE_MAX_SESSIONS` | 동시 통화(기본 4). 서버의 `CALLS_MAX_CONCURRENT`(넣었을 때) + `PHONE_MAX_CONCURRENT` 이상. 인식·합성은 스레드 하나에서 차례로 돌아, 겹친 통화만큼 늦어진다 |
| `VOICE_IDLE_UNLOAD_SECONDS` | 모델을 내리기까지(기본 600) |

더 정확한 인식 모델은 `--build-arg VOICE_STT_REPO=deepdml/faster-whisper-large-v3-turbo-ct2 --build-arg VOICE_STT_REVISION=4df90f75321148c3a29a9e2351b7ddf8f5b115a8` 로 빌드한다. 말 하나에 6초 가까이 걸려 통화에는 느리다.

### 걸린 시간

i7-8700(2018년 데스크톱 6코어), 컨테이너에 CPU 4개, 다른 작업이 돌던 기계에서 쟀다. 입력은 위 합성기로 만든 소리라 사람 목소리의 정확도는 재지 않았다.

| 항목 | 시간 |
|---|---|
| 모델 올리기 | 인식 1.1초, 합성 1.7초 |
| 인식(1~4.5초짜리 말) | 1.4~1.8초. large-v3-turbo 는 5.7초 안팎 |
| 합성(1.3~3.6초짜리 소리) | 0.5~0.9초. 문장마다 내보낸다 |
| 메모리(둘 다 올린 뒤) | 0.9GB |

말이 아닌 소리(무음·소음·박수·타자·기침)는 모두 버렸다. 백색 소음을 섞은 외마디 「응」은 빈 글이 됐다. 다시 잴 때:

```sh
docker run --rm --cpus 4 --entrypoint python pickle-voice-cpu measure_nonspeech.py
```

## 설치(mac, Apple silicon)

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

## 실행(mac)

```sh
./run.sh
curl -H "Authorization: Bearer <VOICE_API_TOKEN>" http://<VOICE_HOST>:11437/v1/health
```

## 로그인할 때 자동 실행

다른 라벨로 설치해 둔 Mac 은 다시 설치할 때 그것을 먼저 내린다(같은 포트를 쓴다).

```sh
launchctl list | grep pickle-voice                       # 설치된 라벨 확인
launchctl bootout "gui/$(id -u)/<이전 라벨>"
rm "$HOME/Library/LaunchAgents/<이전 라벨>.plist"
```

그다음 새 라벨로 설치한다.

```sh
mkdir -p "$HOME/Library/Logs/pickle-voice"
sed -e "s|__GATEWAY_DIR__|$PWD|g" -e "s|__LOG_FILE__|$HOME/Library/Logs/pickle-voice/gateway.log|g" \
  launchd/app.pickleclone.voice.plist > "$HOME/Library/LaunchAgents/app.pickleclone.voice.plist"
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/app.pickleclone.voice.plist"
```

`KeepAlive` 설정이라 종료되면 다시 실행된다. 내릴 때:

```sh
launchctl bootout "gui/$(id -u)/app.pickleclone.voice"
```

저장소를 새로 받은 뒤에는 `VIRTUAL_ENV=.venv uv pip install -r requirements-mac.txt` 를 돌리고 `launchctl kickstart -k "gui/$(id -u)/app.pickleclone.voice"`.

## API

모든 요청에 `Authorization: Bearer <VOICE_API_TOKEN>`. `session` 은 통화 id(`[A-Za-z0-9_:-]`, 64자)다. 같은 `session` 의 인식 연결과 합성 요청은 자리 하나를 같이 쓰고, `session` 수가 `VOICE_MAX_SESSIONS` 를 넘으면 429 다. 받아쓰기는 `session` 이 `dict:` 로 시작하고 동시에 2개까지다.

| 경로 | 요청 | 응답 |
|---|---|---|
| `GET /v1/health` | | `{models: {stt, tts}, dictationStream, sessions, maxSessions, voices, ttsSampleRate}`. 모델은 `unloaded`·`loading`·`loaded`·`failed` |
| `POST /v1/load` | 본문 없음 = 인식만, `{"tts": true}` = 합성도 | 올려져 있으면 200, 올리는 중이면 202. 본문은 health 와 같다 |
| `WS /v1/stt?session=&lang=ko[&partial=1]` | 아래 | 아래 |
| `POST /v1/tts` | `{session, text, voice?}`, `text` 1000자까지 | PCM s16le 모노 스트림, `X-Sample-Rate: 24000`. 중간에 실패하면 응답을 끝맺지 않고 연결을 끊는다 |

`/v1/stt`

| 방향 | 메시지 |
|---|---|
| 받음 | `{"type":"ready"}` — 모델이 올라온 뒤 |
| 보냄 | 바이너리: PCM s16le 16kHz 모노 |
| 보냄 | `{"type":"end"}` — 말 하나의 끝 |
| 보냄 | `{"type":"reset"}` — 모은 소리를 버린다 |
| 받음 | `{"type":"final","text":"…"}` — `end` 마다 하나. 0.1초 미만이면 빈 글. 말이 아니면 `{"type":"final","text":"","noSpeech":true}` |
| 받음 | `{"type":"error","code":"model_unavailable"\|"stt_failed"\|"bad_message"}` |

통화는 중간 글을 내지 않고, 말 하나는 마지막 60초까지다.

받아쓰기(`dict:` 세션)는 600초까지 받는다. `partial=1` 이면 새 소리가 1초 모일 때마다 `{"type":"partial","text":"…"}` 을 낸다(지금까지의 글 전부). 30초를 넘긴 앞부분은 확정해 두고, 앞의 중간 글을 만드는 중이거나 통화의 일이 기다리면 건너뛴다.

말이 아닌 소리의 판정(`pickle_voice/speech.py`)은 `../server/apps/voice/assets/silero_vad.onnx` 를 쓴다. 판정기를 못 올리면 로그에 `load detector failed` 를 남기고 거르지 않는다.

모델은 열린 `session` 이 없고 마지막 사용에서 `VOICE_IDLE_UNLOAD_SECONDS`(600초)가 지나면 내린다. 합성은 `/v1/load` 나 첫 `/v1/tts` 때 올린다.

## 테스트

모델 없이 돈다.

```sh
python3 -m venv .venv-test
.venv-test/bin/pip install -r requirements-test.txt
.venv-test/bin/pytest tests
```

실제 모델로 재기(mac, 1분 안. 컨테이너는 [걸린 시간](#걸린-시간)). 말이 아닌 소리가 빈 글이 아니거나 말이 빈 글이면 실패한다.

```sh
VOICE_STT_MODEL="$HOME/.local/share/pickle-voice/stt" .venv/bin/python measure_nonspeech.py
```
