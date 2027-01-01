package app.pickleclone

import app.pickleclone.call.CallAudioSession
import app.pickleclone.call.SystemCallAudio

/** Swift 가 쓰는 만들기. 프레임워크에는 공개 API 에 나오는 `protocol` 모듈의 타입만 실린다. */
fun systemCallAudio(session: CallAudioSession): SystemCallAudio = SystemCallAudio(session)
