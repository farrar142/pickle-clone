package kr.co.sandcorp.pickle.designsystem

import androidx.annotation.DrawableRes
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.graphics.Color

/** 아이콘 한 벌. 모두 Material Symbols Rounded(Apache 2.0) 24px, 선 굵기 400. 선택된 탭만 채운 모양. */
object PickleIcons {
    enum class Tab(@DrawableRes val outlined: Int, @DrawableRes val filled: Int) {
        Chat(R.drawable.ic_tab_chat, R.drawable.ic_tab_chat_filled),
        Explore(R.drawable.ic_tab_explore, R.drawable.ic_tab_explore_filled),
        Contacts(R.drawable.ic_tab_contacts, R.drawable.ic_tab_contacts_filled),
        Archive(R.drawable.ic_tab_archive, R.drawable.ic_tab_archive_filled),
        My(R.drawable.ic_tab_my, R.drawable.ic_tab_my_filled),
    }

    val Send = R.drawable.ic_send
    val Add = R.drawable.ic_add
    val Mic = R.drawable.ic_mic
    val Call = R.drawable.ic_call
    val Menu = R.drawable.ic_menu
    val Close = R.drawable.ic_close
    val MoreVert = R.drawable.ic_more_vert
    val ChevronRight = R.drawable.ic_chevron_right
    val ArrowBack = R.drawable.ic_arrow_back
    val Share = R.drawable.ic_share
    val Download = R.drawable.ic_download
    val Delete = R.drawable.ic_delete
    val Search = R.drawable.ic_search
    val Web = R.drawable.ic_language
    val Writing = R.drawable.ic_edit_note
    val File = R.drawable.ic_file
    val FileImage = R.drawable.ic_file_image
}

/** 작업 단계. 서버 이벤트의 status 값과 같은 이름. */
enum class TaskStage(val wire: String, @DrawableRes val icon: Int) {
    Queued("queued", R.drawable.ic_task_queued),
    Provisioning("provisioning", R.drawable.ic_task_queued),
    Running("running", R.drawable.ic_task_running),
    Succeeded("succeeded", R.drawable.ic_task_succeeded),
    Failed("failed", R.drawable.ic_task_failed),
    ;

    /** 단계 아이콘·글자 색. */
    val color: Color
        @Composable @ReadOnlyComposable get() = when (this) {
            Queued, Provisioning -> MaterialTheme.colorScheme.onSurfaceVariant
            Running -> MaterialTheme.colorScheme.primary
            Succeeded -> PickleTheme.colors.success
            Failed -> MaterialTheme.colorScheme.error
        }

    companion object {
        fun of(wire: String): TaskStage? = entries.firstOrNull { it.wire == wire }
    }
}
