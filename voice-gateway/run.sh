#!/bin/sh
# env 파일을 읽고 게이트웨이를 띄운다.
set -eu
cd "$(dirname "$0")"
env_file="${VOICE_ENV_FILE:-$HOME/.config/pickle-voice/env}"
if [ -f "$env_file" ]; then
  set -a
  . "$env_file"
  set +a
fi
exec .venv/bin/python -m pickle_voice
