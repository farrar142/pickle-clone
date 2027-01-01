package app.pickleclone.ui.call

import app.pickleclone.AppController
import app.pickleclone.Screen
import app.pickleclone.call.CallBackend
import app.pickleclone.call.CallController
import app.pickleclone.call.CallForeground
import app.pickleclone.call.CallTransport
import app.pickleclone.call.PhoneBackend
import app.pickleclone.call.PhoneCallController
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.createCall
import app.pickleclone.protocol.endCall
import app.pickleclone.protocol.phoneCalls
import app.pickleclone.protocol.phoneCall
import app.pickleclone.protocol.phoneCallDetail
import app.pickleclone.protocol.pickUpPhoneCall
import app.pickleclone.protocol.declinePhoneCall
import app.pickleclone.protocol.endPhoneCall
import app.pickleclone.protocol.choosePhoneScript
import app.pickleclone.protocol.callAvailability
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** 앱의 통화 조립. [newTransport] 의 값은 마이크를 켠 채로 들어가는가다. 로그아웃하면 통화도 끝낸다. */
fun callEntry(
    scope: CoroutineScope,
    api: PickleApi,
    sessions: SessionManager,
    controller: AppController,
    newTransport: (openMic: Boolean) -> CallTransport,
    foreground: CallForeground,
    /** 받는 전화가 마이크를 쓸 때 [foreground] 에 넘기는 이름. */
    foregroundName: () -> String,
    now: () -> Long,
    onCancelled: (String) -> Unit = {},
    /** 받는 전화가 띄우는 것. */
    phoneForeground: CallForeground = foreground,
): CallEntry {
    val backend = object : CallBackend {
        override suspend fun create() = sessions.authorized { api.createCall(it) }

        override suspend fun end(callId: String, reason: String) {
            sessions.authorized { api.endCall(it, callId, reason) }
        }
    }
    val calls = CallController(scope, backend, { newTransport(true) }, foreground, controller.proactive.events, now)
    val phoneBackend = object : PhoneBackend {
        override suspend fun list() = sessions.authorized { api.phoneCalls(it) }

        override suspend fun get(id: String) = sessions.authorized { api.phoneCall(it, id) }

        override suspend fun lines(id: String) = when (val r = sessions.authorized { api.phoneCallDetail(it, id) }) {
            is ApiResult.Ok -> ApiResult.Ok(r.value.lines)
            is ApiResult.Failure -> r
            is ApiResult.NetworkError -> r
        }

        override suspend fun pickUp(id: String) = sessions.authorized { api.pickUpPhoneCall(it, id) }

        override suspend fun decline(id: String) = sessions.authorized { api.declinePhoneCall(it, id) }

        override suspend fun end(id: String, notJoined: Boolean) = sessions.authorized { api.endPhoneCall(it, id, notJoined) }

        override suspend fun script(id: String, script: String) = sessions.authorized { api.choosePhoneScript(it, id, script) }
    }
    val phone = PhoneCallController(scope, phoneBackend, { newTransport(false) }, phoneForeground, controller.proactive.events, foregroundName, onCancelled)
    scope.launch {
        controller.screen.collect {
            if (it is Screen.Login || it is Screen.Invite) {
                calls.end()
                phone.reset()
            }
        }
    }
    return CallEntry(calls, now, phone) { (sessions.authorized { api.callAvailability(it) } as? ApiResult.Ok)?.value }
}
