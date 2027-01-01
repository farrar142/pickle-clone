package app.pickleclone.ui

import androidx.compose.runtime.Composable
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.birth_confirm_back
import app.pickleclone.ui.resources.birth_confirm_message
import app.pickleclone.ui.resources.birth_confirm_save
import app.pickleclone.ui.resources.birth_confirm_title
import org.jetbrains.compose.resources.stringResource

/** 바꿀 수 없게 되는 생년월일은 저장 전에 알리고 확인받는다. */
@Composable
internal fun BirthLockConfirm(birthDate: String, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    PickleConfirmDialog(
        title = stringResource(Res.string.birth_confirm_title),
        message = stringResource(Res.string.birth_confirm_message, birthDate),
        confirm = stringResource(Res.string.birth_confirm_save),
        dismiss = stringResource(Res.string.birth_confirm_back),
        onConfirm = onConfirm,
        onDismiss = onDismiss,
    )
}
