package app.pickleclone.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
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
import app.pickleclone.designsystem.SystemTextSize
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

/** 보관함의 + 자리: 문서 만들기, 그림 만들기(명세 18 §10). 서버에 있는 것만 두고, 누르면 [onAsk] 로 내 말을 보낸다. */
@Composable
internal fun ArchiveAddMenu(onAsk: (String) -> Unit, modifier: Modifier = Modifier) {
    val server = LocalProactive.current.server
    var features by remember { mutableStateOf(Features()) }
    LaunchedEffect(server) {
        if (server == null) return@LaunchedEffect
        (server.sessions.authorized { server.api.features(it) } as? ApiResult.Ok)?.let { features = it.value }
    }
    val rows = listOfNotNull(
        if (features.documents) stringResource(Res.string.archive_make_document) to stringResource(Res.string.archive_make_document_say) else null,
        if (features.imageGeneration) stringResource(Res.string.archive_make_image) to stringResource(Res.string.archive_make_image_say) else null,
    )
    if (rows.isEmpty()) return
    var open by remember { mutableStateOf(false) }
    Box(modifier.padding(PickleTheme.spacing.screenHorizontal)) {
        FloatingActionButton({ open = true }) { Icon(painterResource(PickleIcons.Add), contentDescription = stringResource(Res.string.archive_add)) }
        DropdownMenu(open, { open = false }) {
            SystemTextSize {
                for ((label, say) in rows) {
                    DropdownMenuItem(text = { Text(label) }, onClick = {
                        open = false
                        onAsk(say)
                    })
                }
            }
        }
    }
}
