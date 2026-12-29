package app.pickleclone.ui

import androidx.compose.runtime.staticCompositionLocalOf
import app.pickleclone.DeleteOutcome
import app.pickleclone.protocol.AccountDeletionPreview

/** null 이면 계정 삭제 자리가 없다. [enabled] 는 서버가 켰는가, [preview] 는 못 받으면 null. */
class AccountDeletionUi(
    val enabled: suspend () -> Boolean,
    val preview: suspend () -> AccountDeletionPreview?,
    val delete: suspend (pickleName: String?) -> DeleteOutcome,
    val signInAgain: () -> Unit,
)

val LocalAccountDeletion = staticCompositionLocalOf<AccountDeletionUi?> { null }
