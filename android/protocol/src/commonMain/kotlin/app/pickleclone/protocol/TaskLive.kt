package app.pickleclone.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull

/** 작업 카드의 `plan`(명세 20 §4): 구간 길이와 채운 구간 수. */
data class TaskPlan(val segments: List<Int>, val done: Int)

/** `plan` 이 없거나(옛 서버) 읽을 수 없으면 null. */
fun taskPlan(state: JsonElement): TaskPlan? {
    val plan = (state as? JsonObject)?.get("plan") as? JsonObject ?: return null
    val segments = (plan["segments"] as? JsonArray)?.map { (it as? JsonPrimitive)?.intOrNull ?: 0 } ?: return null
    if (segments.isEmpty() || segments.size > 5 || segments.any { it <= 0 }) return null
    val done = (plan["done"] as? JsonPrimitive)?.intOrNull ?: return null
    return TaskPlan(segments, done.coerceIn(0, segments.size))
}

/** 잠금 화면의 작업 현황 하나. [state] 는 running·input·choice·approval·done·failed·removed. */
data class TaskLive(
    val taskId: String,
    val cardId: String,
    val state: String,
    val title: String,
    val body: String,
    val segments: List<Int> = emptyList(),
    val done: Int = 0,
    val hidden: Boolean = false,
)

/** 현황을 그리는 곳. 띄우고 고치고 끝내는 것은 모두 여기를 지난다 — 나중에 푸시가 생겨도 구현만 바뀐다. */
interface TaskLiveSurface {
    /** 떠 있고 끝나지 않은 것. */
    fun shown(): List<TaskLive>

    /** 띄우거나 고친다. 새로 띄우지 못하면(앱이 뒤에 있다 등) false. */
    fun show(view: TaskLive): Boolean

    /** [dismissAtMs] 까지 끝난 모습을 두고 닫는다. null 이면 바로 닫는다. */
    fun end(view: TaskLive, dismissAtMs: Long?)
}

/** 다시 열었을 때 서버에 물은 결과. */
sealed interface TaskLookup {
    /** `GET /v1/tasks/{id}` 의 `status` 와, 도는 일이면 작업 카드의 지금 상태. */
    data class Status(val status: String, val card: JsonElement? = null) : TaskLookup

    data object Missing : TaskLookup

    /** 묻지 못했다. 그대로 둔다. */
    data object Unknown : TaskLookup
}

private val ENDED = setOf("done", "failed", "removed")
private val STATES = ENDED + setOf("running", "input", "approval")
private val FINISHED = setOf("done", "failed", "cancelled")

/** 고르기는 `state` 가 `input` 이고 본문이 서버의 고정 문구(`CHOICE_WAITING_LABEL`)다. */
private val CHOICE_LABELS = setOf("선택을 기다리는 중", "Waiting for your choice", "選択を待っています")
private const val DISMISS_MS = 10 * 60_000L
/** 끈 순간 이미 날아오던 갱신을 버리는 시간. */
private const val OFF_MS = 10_000L
private const val OFF = "off"
private const val KEEP = 50

/** 서버의 `task_progress` 를 현황에 옮긴다. 안드로이드의 `TaskProgressNotifier` 와 같은 규칙이다. */
class TaskLiveBoard(
    private val surface: TaskLiveSurface,
    private val load: () -> String,
    private val save: (String) -> Unit,
    private val userId: () -> String?,
    /** 앱 잠금이나 「알림 내용 숨기기」. */
    private val hidden: () -> Boolean,
    private val now: () -> Long,
) {
    /** 작업마다의 마지막 `seq`, 더는 띄우지 않는지(끝남·지움), 띄운 적이 있는지. */
    private data class Mark(val seq: Long = 0, val closed: Boolean = false, val started: Boolean = false)

    private fun marks(): LinkedHashMap<String, Mark> {
        val marks = LinkedHashMap<String, Mark>()
        for (line in load().lineSequence()) {
            val parts = line.split('\t')
            if (parts.size == 4) marks[parts[0]] = Mark(parts[1].toLongOrNull() ?: 0, parts[2] == "1", parts[3] == "1")
        }
        return marks
    }

    /** 「작업 진행」을 마지막으로 끈 때. */
    private fun offAt(): Long? = load().lineSequence().firstOrNull { it.startsWith("$OFF\t") }?.substringAfter('\t')?.toLongOrNull()

    private fun mark(taskId: String, change: (Mark) -> Mark) {
        val marks = marks()
        val next = change(marks.remove(taskId) ?: Mark())
        marks[taskId] = next
        fun flag(on: Boolean) = if (on) "1" else "0"
        val lines = marks.entries.toList().takeLast(KEEP).map { (id, m) -> "$id\t${m.seq}\t${flag(m.closed)}\t${flag(m.started)}" }
        save((listOfNotNull(offAt()?.let { "$OFF\t$it" }) + lines).joinToString("\n"))
    }

    fun handle(data: Map<String, String>) {
        if (data["type"] != "task_progress") return
        fun value(key: String) = data[key]?.takeIf { it.isNotBlank() }
        val user = value("userId") ?: return
        if (user != userId()) return
        val taskId = value("taskId") ?: return
        val cardId = value("cardId") ?: return
        val seq = value("seq")?.toLongOrNull() ?: return
        val state = value("state")?.takeIf { it in STATES } ?: return
        val mark = marks()[taskId] ?: Mark()
        if (seq <= mark.seq) return
        val ended = state in ENDED
        mark(taskId) { it.copy(seq = seq, closed = it.closed || ended) }
        val current = surface.shown().firstOrNull { it.taskId == taskId }
        val segments = value("segments")?.split(',')?.map { it.toIntOrNull() ?: 0 }?.takeIf { list -> list.size <= 5 && list.all { it > 0 } }.orEmpty()
        val body = data["body"].orEmpty()
        val view = TaskLive(
            taskId,
            cardId,
            if (state == "input" && body in CHOICE_LABELS) "choice" else state,
            data["title"].orEmpty(),
            body,
            segments,
            data["done"]?.toIntOrNull()?.coerceIn(0, segments.size) ?: 0,
            hidden(),
        )
        if (state == "removed") {
            current?.let { surface.end(view, null) }
            return
        }
        // 지웠거나 끝난 작업은 다시 띄우지 않는다.
        if (mark.closed) return
        // 띄운 것이 없어졌으면 사용자가 밀어서 지운 것이다.
        if (current == null && mark.started) {
            mark(taskId) { it.copy(closed = true) }
            return
        }
        if (ended) {
            val dismissAt = value("dismissAt")?.toLongOrNull() ?: (now() + DISMISS_MS)
            if (current != null) surface.end(view, dismissAt.takeIf { it > now() })
            return
        }
        if (offAt()?.let { now() - it in 0 until OFF_MS } == true) return
        if (surface.show(view)) mark(taskId) { it.copy(started = true) }
    }

    /** 앱 잠금·「알림 내용 숨기기」가 바뀌었다. */
    fun redraw() {
        val hide = hidden()
        surface.shown().forEach { surface.show(it.copy(hidden = hide)) }
    }

    /** 앱을 열었다: 서버에서 끝난 일은 닫고, 도는 일은 작업 카드의 지금 모습에 맞춘다. */
    suspend fun reconcile(lookup: suspend (TaskLive) -> TaskLookup) {
        for (view in surface.shown()) {
            val found = lookup(view)
            if (found == TaskLookup.Missing || (found is TaskLookup.Status && found.status in FINISHED)) {
                close(view)
                continue
            }
            // 묻는 사이에 끝난 것은 건드리지 않는다.
            val current = surface.shown().firstOrNull { it.taskId == view.taskId } ?: continue
            if (found !is TaskLookup.Status || found.status != "running") continue
            val card = found.card as? JsonObject ?: continue
            val plan = taskPlan(card)
            surface.show(
                current.copy(
                    state = "running",
                    body = (card["currentLabel"] as? JsonPrimitive)?.contentOrNull ?: current.body,
                    segments = plan?.takeIf { it.done < it.segments.size }?.segments ?: current.segments,
                    done = plan?.takeIf { it.done < it.segments.size }?.done ?: current.done,
                    hidden = hidden(),
                ),
            )
        }
    }

    /** 「작업 끝」 알림이 떴다: 현황은 거두고 다시 띄우지 않는다. */
    fun replaced(taskId: String) {
        surface.shown().firstOrNull { it.taskId == taskId }?.let(::close) ?: mark(taskId) { it.copy(closed = true) }
    }

    /** 「작업 진행」을 껐다. 다시 켜면 돌던 작업은 다음 갱신에 뜨고, 밀어서 지운 것은 뜨지 않는다. */
    fun off() {
        val shown = surface.shown()
        val ids = shown.map { it.taskId }.toSet()
        // 밀어서 지운 것은 다음 갱신에야 알게 되므로, 띄운 표시를 거두기 전에 가려 닫는다.
        marks().filterValues { it.started && !it.closed }.keys.forEach { taskId ->
            mark(taskId) { if (taskId in ids) it.copy(started = false) else it.copy(closed = true) }
        }
        val rest = load().lineSequence().filterNot { it.startsWith("$OFF\t") || it.isEmpty() }
        save((sequenceOf("$OFF\t${now()}") + rest).joinToString("\n"))
        shown.forEach { surface.end(it, null) }
    }

    /** 로그아웃: 적어 둔 것을 비운다. 떠 있는 것은 부른 쪽이 닫는다. */
    fun clear() = save("")

    private fun close(view: TaskLive) {
        mark(view.taskId) { it.copy(closed = true) }
        surface.end(view, null)
    }
}
