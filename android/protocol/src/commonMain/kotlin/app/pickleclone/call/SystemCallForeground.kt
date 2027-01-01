@file:OptIn(ExperimentalObjCName::class)

package app.pickleclone.call

import kotlin.experimental.ExperimentalObjCName
import kotlin.native.ObjCName

/** 통화를 휴대폰의 시스템 통화로 올리는 것(아이폰은 Swift 가 CallKit 으로 구현한다). 올리지 못해도 통화는 이어진다. */
@ObjCName("SystemCallDevice", exact = true)
interface SystemCallDevice {
    fun start(name: String, listener: SystemCallListener)

    fun connected()

    fun setMuted(muted: Boolean)

    /** 앱이 끝냈다. 올린 것이 없어도 부른다. */
    fun end()
}

/** 메인 스레드에서 부른다. */
@ObjCName("SystemCallListener", exact = true)
interface SystemCallListener {
    /** 시스템에서 끝냈다. [otherCall] 은 다른 전화나 시스템이 가져간 것이다. */
    fun ended(otherCall: Boolean)

    /** 잠금 화면·헤드셋·차량에서 음소거를 바꿨다. */
    fun muted(muted: Boolean)
}

class SystemCallForeground(private val device: SystemCallDevice, private val calls: () -> CallController) : CallForeground {
    private val listener = object : SystemCallListener {
        override fun ended(otherCall: Boolean) = calls().end(if (otherCall) CallController.REASON_PHONE else CallController.REASON_USER)

        override fun muted(muted: Boolean) = calls().setMuted(muted)
    }

    override fun start(pickleName: String) = device.start(pickleName, listener)

    override fun stop() = device.end()

    override fun connected() = device.connected()

    override fun muted(muted: Boolean) = device.setMuted(muted)
}
