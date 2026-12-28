# 가짜 상대의 음성. 저장소에 소리 파일을 두지 않고 빌드 때 만든다.
set -eu
out="$1"
mkdir -p "$out"
say() {
  espeak-ng -v ko -w /tmp/say.wav "$2"
  sox /tmp/say.wav -r 8000 -c 1 -b 16 "$out/$1.wav"
}
say greeting '네, 여보세요. 가짜 식당입니다.'
say announcement '안녕하세요. 가짜 식당입니다. 영업시간은 오전 열한 시부터 오후 아홉 시까지입니다. 예약은 일 번, 위치 안내는 이 번, 직원 연결은 영 번을 눌러 주세요.'
say yes '네, 좋습니다.'
say voicemail '지금은 전화를 받을 수 없습니다. 삐 소리 뒤에 메시지를 남겨 주세요.'
sox -n -r 8000 -c 1 -b 16 "$out/beep.wav" synth 0.5 sine 1000
rm /tmp/say.wav
