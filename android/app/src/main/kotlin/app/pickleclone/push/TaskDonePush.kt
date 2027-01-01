package app.pickleclone.push

/** 서버가 작업 끝에 보내는 FCM 데이터 메시지(`type=task_done`). 모르는 종류나 빠진 값이면 null. */
data class TaskDonePush(val taskId: String, val cardId: String, val title: String, val ok: Boolean, val summary: String) {
    companion object {
        private val UNABLE = listOf("하지 못했어요", "Couldn’t do it", "できませんでした", "無法完成", "Yapılamadı")

        fun from(data: Map<String, String>): TaskDonePush? {
            if (data["type"] != "task_done") return null
            val taskId = data["taskId"]?.takeIf { it.isNotBlank() } ?: return null
            val cardId = data["cardId"]?.takeIf { it.isNotBlank() } ?: return null
            val summary = data["summary"].orEmpty()
            // 서버는 하지 못하고 끝난 일도 `succeeded` 로 보내고 결과 줄 앞에 [UNABLE] 를 붙인다. 제목이 그 말을 하므로 본문에서는 뗀다.
            val unable = UNABLE.firstOrNull(summary::startsWith)
            val ok = data["status"] != "failed" && unable == null
            return TaskDonePush(taskId, cardId, data["title"].orEmpty(), ok, summary.removePrefix(unable.orEmpty()).removePrefix(" · "))
        }
    }
}

/** 서버가 허락 카드를 띄운 직후 보내는 FCM 데이터 메시지(`type=permission_request`). */
/** `input=1` 이면 입력 카드다(명세 03 §8). */
data class PermissionPush(val requestId: String, val taskId: String, val cardId: String, val title: String, val input: Boolean = false, val choice: Boolean = false) {
    companion object {
        fun from(data: Map<String, String>): PermissionPush? {
            if (data["type"] != "permission_request") return null
            val requestId = data["requestId"]?.takeIf { it.isNotBlank() } ?: return null
            val taskId = data["taskId"]?.takeIf { it.isNotBlank() } ?: return null
            val cardId = data["cardId"]?.takeIf { it.isNotBlank() } ?: return null
            return PermissionPush(requestId, taskId, cardId, data["title"].orEmpty(), data["input"] == "1", data["choice"] == "1")
        }
    }
}

/** 피클끼리 대화 알림(`type=peer`, `server/packages/protocol` 의 `PeerPushData`). 글은 서버 고정 문구다. */
data class PeerPush(val errandId: String, val cardId: String, val title: String, val body: String, val start: Boolean = false, val ask: Boolean = false) {
    companion object {
        fun from(data: Map<String, String>): PeerPush? {
            if (data["type"] != "peer") return null
            val errandId = data["errandId"]?.takeIf { it.isNotBlank() } ?: return null
            // 대화 시작은 아직 카드가 없다(누르면 채팅이 열린다).
            val start = data["start"] == "1"
            val cardId = data["cardId"]?.takeIf { it.isNotBlank() } ?: if (start) "" else return null
            val title = data["title"]?.takeIf { it.isNotBlank() } ?: return null
            return PeerPush(errandId, cardId, title, data["body"].orEmpty(), start, data["ask"] == "1")
        }
    }
}

/** 화면에 떠 있는 액티비티 수. 0 이면 앱은 후경이다. */
object AppForeground {
    @Volatile private var started = 0

    @Volatile private var left = false

    val isForeground: Boolean get() = started > 0

    /** 화면이 맨 앞에서 입력을 받는 중이다. 홈으로 가는 순간 거짓이 된다([isForeground] 는 조금 뒤에야). */
    @Volatile var resumed = false

    /** 앱에서 결과·기록을 본 연습 전화. */
    val seenPhones: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()

    /** 화면이 하나 시작됐다. 앱이 뒤에 갔다가 돌아온 것이면 true. */
    fun onStart(): Boolean {
        val returned = left && started == 0
        left = false
        started += 1
        return returned
    }

    /** [rotating] 은 회전 등으로 곧 다시 만들어지는 것이라 뒤로 간 것이 아니다. 앱이 뒤로 갔으면 true. */
    fun onStop(rotating: Boolean = false): Boolean {
        started = (started - 1).coerceAtLeast(0)
        val leaving = started == 0 && !rotating
        if (leaving) left = true
        return leaving
    }

    fun reset() {
        started = 0
        left = false
        resumed = false
        seenPhones.clear()
    }
}
