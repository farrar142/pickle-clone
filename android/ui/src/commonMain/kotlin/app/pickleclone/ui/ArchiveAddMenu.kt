package app.pickleclone.ui

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.OutlinedTextField
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.ui.resources.archive_make_title
import app.pickleclone.ui.resources.archive_make_web
import app.pickleclone.ui.resources.archive_make_web_say
import app.pickleclone.ui.resources.archive_make_other
import app.pickleclone.ui.resources.archive_make_send
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.Features
import app.pickleclone.protocol.features
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.archive_add
import app.pickleclone.ui.resources.archive_make_document
import app.pickleclone.ui.resources.archive_make_document_say
import app.pickleclone.ui.resources.archive_make_image
import app.pickleclone.ui.resources.archive_make_image_say
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

/** 보관함의 + 자리: 무엇을 만들지 묻는다(명세 21 §16.5). 고르거나 적으면 [onAsk] 로 내 말을 보낸다. */
@Composable
internal fun ArchiveAddMenu(pickleName: String, onAsk: (String) -> Unit, modifier: Modifier = Modifier) {
    val server = LocalProactive.current.server
    var features by remember { mutableStateOf(Features()) }
    LaunchedEffect(server) {
        if (server == null) return@LaunchedEffect
        (server.sessions.authorized { server.api.features(it) } as? ApiResult.Ok)?.let { features = it.value }
    }
    val rows = listOfNotNull(
        if (features.documents) stringResource(Res.string.archive_make_document) to stringResource(Res.string.archive_make_document_say) else null,
        if (features.imageGeneration) stringResource(Res.string.archive_make_image) to stringResource(Res.string.archive_make_image_say) else null,
        stringResource(Res.string.archive_make_web) to stringResource(Res.string.archive_make_web_say),
    )
    var open by remember { mutableStateOf(false) }
    var own by remember { mutableStateOf("") }
    val ask: (String) -> Unit = { say ->
        open = false
        own = ""
        onAsk(say)
    }
    Box(modifier.padding(PickleTheme.spacing.screenHorizontal)) {
        FloatingActionButton({ open = true }) { Icon(painterResource(PickleIcons.Add), contentDescription = stringResource(Res.string.archive_add)) }
        if (open) {
            PickleConfirmDialog(
                stringResource(Res.string.archive_make_title, pickleName),
                confirm = stringResource(Res.string.archive_make_send),
                onConfirm = { ask(own.trim()) },
                onDismiss = { open = false },
                confirmEnabled = own.isNotBlank(),
            ) {
                for ((label, say) in rows) ListRow(label, onClick = { ask(say) })
                OutlinedTextField(own, { own = it }, Modifier.fillMaxWidth(), label = { Text(stringResource(Res.string.archive_make_other)) })
            }
        }
    }
}
