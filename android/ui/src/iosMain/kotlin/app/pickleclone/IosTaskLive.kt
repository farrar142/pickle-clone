package app.pickleclone

import app.pickleclone.protocol.TaskLive
import app.pickleclone.protocol.TaskLiveSurface

/** 잠금 화면 현황 하나. [segments] 는 「33,33,34」, 단계가 없으면 빈 글. */
data class LiveTask(
    val taskId: String,
    val cardId: String,
    val state: String,
    val title: String,
    val body: String,
    val segments: String,
    val done: Int,
    val hidden: Boolean,
)

/** 잠금 화면 현황(Live Activity)의 Swift 구현. 띄우고 고치고 끝내는 곳은 여기 하나다. */
interface LiveActivityBridge {
    /** 원격 푸시를 받는 빌드에서 현황의 푸시 토큰을 받는다. */
    fun watchTokens(onToken: (key: String, token: String) -> Unit)

    /** 떠 있고 끝나지 않은 작업 현황. */
    fun tasks(): List<LiveTask>

    /** 띄우거나 고친다. 새로 띄우지 못하면 false. */
    fun show(task: LiveTask): Boolean

    /** [dismissAtMs] 까지 두고 닫는다. 0 이면 바로 닫는다. */
    fun end(task: LiveTask, dismissAtMs: Long)

    /** 끝난 모습으로 남아 있는 것을 닫는다. */
    fun clearEnded()

    /** 통화 현황. 원격 푸시를 받는 빌드에만 띄운다. */
    fun call(key: String, state: String, title: String, body: String, ended: Boolean)

    /** 통화 현황을 다시 그린다(내용 숨기기가 바뀌었을 때). */
    fun redrawCalls()

    fun endAll()
}

internal class IosTaskLiveSurface(private val bridge: LiveActivityBridge) : TaskLiveSurface {
    override fun shown(): List<TaskLive> = bridge.tasks().map { task ->
        val segments = task.segments.split(',').mapNotNull { it.toIntOrNull() }
        TaskLive(task.taskId, task.cardId, task.state, task.title, task.body, segments, task.done, task.hidden)
    }

    override fun show(view: TaskLive) = bridge.show(view.bridged())

    override fun end(view: TaskLive, dismissAtMs: Long?) = bridge.end(view.bridged(), dismissAtMs ?: 0)

    private fun TaskLive.bridged() = LiveTask(taskId, cardId, state, title, body, segments.joinToString(","), done, hidden)
}
