package app.pickleclone.protocol

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

// 서버가 이 휴대폰에 시키는 일(명세 15 §7). 타입은 서버의 `POST /v1/device-requests/:id` 를 따른다.

data class DeviceAnswer(val ok: Boolean, val result: JsonObject? = null)

/** `kind` 하나를 하는 일. */
fun interface DeviceTask {
    suspend fun run(params: JsonObject): DeviceAnswer
}

suspend fun PickleApi.answerDeviceRequest(accessToken: String, requestId: String, answer: DeviceAnswer): ApiResult<Unit> {
    val body = JsonObject(
        buildMap {
            put("ok", JsonPrimitive(answer.ok))
            answer.result?.let { put("result", it) }
        },
    )
    return post("v1/device-requests/$requestId", body.toString(), accessToken) {}
}

/** 내 기기 앞으로 온 것만 한 번씩 하고 결과를 올린다. 할 줄 모르는 `kind` 는 실패로 답해 서버가 기다리지 않게 한다. */
class DeviceRequests(
    private val api: PickleApi,
    private val sessions: SessionManager,
    private val store: SessionStore,
    private val scope: CoroutineScope,
    private val tasks: Map<String, DeviceTask> = emptyMap(),
) {
    private val seen = HashSet<String>()

    /** 한 스레드에서 부른다. */
    fun handle(request: ServerEvent.DeviceRequest) {
        if (request.deviceId != store.deviceId() || !seen.add(request.requestId)) return
        scope.launch {
            val answer = try {
                tasks[request.kind]?.run(request.params) ?: DeviceAnswer(false)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                DeviceAnswer(false)
            }
            sessions.authorized { api.answerDeviceRequest(it, request.requestId, answer) }
        }
    }
}
