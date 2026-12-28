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
# 스테이징에서 앱으로 눌러 보는 상대(docs/staging.md 「통화」).
say shop '네, 가짜 식당입니다.'
say go '네, 말씀하세요.'
say ok '네, 가능합니다.'
say right '네, 맞아요.'
say other_time '그 시간은 다 찼어요. 저녁 여덟 시는 어떠세요?'
say hold '아, 잠시만요.'
say full '죄송하지만 그날은 예약이 어렵습니다.'
say refuse '인공지능 전화는 받지 않아요. 다시 전화하지 마세요.'
sox -n -r 8000 -c 1 -b 16 "$out/beep.wav" synth 0.5 sine 1000
rm /tmp/say.wav
