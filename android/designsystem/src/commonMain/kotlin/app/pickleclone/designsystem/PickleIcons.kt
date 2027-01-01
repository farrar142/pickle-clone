package app.pickleclone.designsystem

import app.pickleclone.designsystem.resources.ic_stop
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.graphics.Color
import app.pickleclone.designsystem.resources.Res
import app.pickleclone.designsystem.resources.ic_add
import app.pickleclone.designsystem.resources.ic_arrow_back
import app.pickleclone.designsystem.resources.ic_call
import app.pickleclone.designsystem.resources.ic_call_end
import app.pickleclone.designsystem.resources.ic_mic_off
import app.pickleclone.designsystem.resources.ic_speaker
import app.pickleclone.designsystem.resources.ic_chevron_right
import app.pickleclone.designsystem.resources.ic_close
import app.pickleclone.designsystem.resources.ic_delete
import app.pickleclone.designsystem.resources.ic_credit_card
import app.pickleclone.designsystem.resources.ic_lock
import app.pickleclone.designsystem.resources.ic_visibility
import app.pickleclone.designsystem.resources.ic_visibility_off
import app.pickleclone.designsystem.resources.ic_copy
import app.pickleclone.designsystem.resources.ic_download
import app.pickleclone.designsystem.resources.ic_edit_note
import app.pickleclone.designsystem.resources.ic_file
import app.pickleclone.designsystem.resources.ic_file_image
import app.pickleclone.designsystem.resources.ic_language
import app.pickleclone.designsystem.resources.ic_menu
import app.pickleclone.designsystem.resources.ic_mic
import app.pickleclone.designsystem.resources.ic_more_vert
import app.pickleclone.designsystem.resources.ic_notifications_off
import app.pickleclone.designsystem.resources.ic_search
import app.pickleclone.designsystem.resources.ic_send
import app.pickleclone.designsystem.resources.ic_share
import app.pickleclone.designsystem.resources.ic_tab_archive
import app.pickleclone.designsystem.resources.ic_tab_archive_filled
import app.pickleclone.designsystem.resources.ic_tab_chat
import app.pickleclone.designsystem.resources.ic_tab_chat_filled
import app.pickleclone.designsystem.resources.ic_tab_contacts
import app.pickleclone.designsystem.resources.ic_tab_contacts_filled
import app.pickleclone.designsystem.resources.ic_tab_explore
import app.pickleclone.designsystem.resources.ic_tab_explore_filled
import app.pickleclone.designsystem.resources.ic_tab_my
import app.pickleclone.designsystem.resources.ic_tab_my_filled
import app.pickleclone.designsystem.resources.ic_task_failed
import app.pickleclone.designsystem.resources.ic_task_queued
import app.pickleclone.designsystem.resources.ic_task_running
import app.pickleclone.designsystem.resources.ic_task_succeeded
import org.jetbrains.compose.resources.DrawableResource

/** 아이콘 한 벌. 모두 Material Symbols Rounded(Apache 2.0) 24px, 선 굵기 400. 선택된 탭만 채운 모양. */
object PickleIcons {
    enum class Tab(val outlined: DrawableResource, val filled: DrawableResource) {
        Chat(Res.drawable.ic_tab_chat, Res.drawable.ic_tab_chat_filled),
        Explore(Res.drawable.ic_tab_explore, Res.drawable.ic_tab_explore_filled),
        Contacts(Res.drawable.ic_tab_contacts, Res.drawable.ic_tab_contacts_filled),
        Archive(Res.drawable.ic_tab_archive, Res.drawable.ic_tab_archive_filled),
        My(Res.drawable.ic_tab_my, Res.drawable.ic_tab_my_filled),
    }

    val Send = Res.drawable.ic_send
    val Add = Res.drawable.ic_add
    val Mic = Res.drawable.ic_mic
    val Call = Res.drawable.ic_call
    val Menu = Res.drawable.ic_menu
    val Close = Res.drawable.ic_close
    val MoreVert = Res.drawable.ic_more_vert
    val NotificationsOff = Res.drawable.ic_notifications_off
    val ChevronRight = Res.drawable.ic_chevron_right
    val ArrowBack = Res.drawable.ic_arrow_back
    val Share = Res.drawable.ic_share
    val Download = Res.drawable.ic_download
    val Copy = Res.drawable.ic_copy
    val Delete = Res.drawable.ic_delete
    val Search = Res.drawable.ic_search
    val Web = Res.drawable.ic_language
    val CreditCard = Res.drawable.ic_credit_card
    val Lock = Res.drawable.ic_lock
    val Visibility = Res.drawable.ic_visibility
    val VisibilityOff = Res.drawable.ic_visibility_off
    val Writing = Res.drawable.ic_edit_note
    val File = Res.drawable.ic_file
    val FileImage = Res.drawable.ic_file_image
    val CallEnd = Res.drawable.ic_call_end
    val MicOff = Res.drawable.ic_mic_off
    val Speaker = Res.drawable.ic_speaker
    val Stop = Res.drawable.ic_stop
}

/** 작업 단계. 서버 이벤트의 status 값과 같은 이름. */
enum class TaskStage(val wire: String, val icon: DrawableResource) {
    Queued("queued", Res.drawable.ic_task_queued),
    Provisioning("provisioning", Res.drawable.ic_task_queued),
    Running("running", Res.drawable.ic_task_running),
    Succeeded("succeeded", Res.drawable.ic_task_succeeded),
    Failed("failed", Res.drawable.ic_task_failed),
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
