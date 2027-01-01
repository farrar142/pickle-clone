@file:OptIn(ExperimentalObjCName::class)

package app.pickleclone.call

import kotlin.experimental.ExperimentalObjCName
import kotlin.native.ObjCName

/** 시스템 통화 동안의 소리 세션(아이폰은 Swift 가 구현한다). */
@ObjCName("CallAudioSession", exact = true)
interface CallAudioSession {
    /** 세션을 시스템에 맡기고 켜 주기를 기다린다. */
    fun take()

    /** 앱이 다시 스스로 세션을 켜고 끄게 한다. */
    fun release()

    /** 시스템이 세션을 켜고 끈 대로 소리를 돌리고 멈춘다. */
    fun setRunning(running: Boolean)
}

/** 메인 스레드에서 부른다. */
@ObjCName("SystemCallAudio", exact = true)
class SystemCallAudio(private val session: CallAudioSession) {
    /** 시스템 통화가 세션을 쥐고 있다. */
    var holds = false
        private set

    fun starting() {
        holds = true
        session.take()
    }

    /** 통화가 어느 길로 끝나든 부른다. */
    fun ended() {
        if (!holds) return
        holds = false
        session.release()
    }

    fun activated() = session.setRunning(true)

    fun deactivated() {
        if (holds) session.setRunning(false)
    }
}
