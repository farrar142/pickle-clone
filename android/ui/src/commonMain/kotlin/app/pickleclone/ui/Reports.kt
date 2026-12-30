package app.pickleclone.ui

import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.semantics
import app.pickleclone.designsystem.PickleDialog
import androidx.compose.ui.window.DialogProperties
import app.pickleclone.AppController
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ReportRequest
import app.pickleclone.ui.basics.ReportScreen
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.report_bad_answer
import app.pickleclone.ui.resources.report_title
import org.jetbrains.compose.resources.stringResource

/** 문제 신고를 보내는 길과, 말풍선에서 연 신고의 상태. */
@Stable
class ReportsUi(
    val appVersion: String,
    val model: String,
    /** 신고 화면이 스크린샷·녹화를 올릴 새 상자. null 이면 붙이기를 두지 않는다. */
    val newFiles: (() -> AttachmentUi)? = null,
    val send: suspend (ReportRequest) -> ApiResult<Unit>,
) {
    /** 길게 누른 말풍선의 글. */
    var picked by mutableStateOf<String?>(null)

    /** 그 글로 연 신고 화면. */
    var asking by mutableStateOf<String?>(null)
}

/** null 이면 신고로 가는 길을 두지 않는다. */
val LocalReports = staticCompositionLocalOf<ReportsUi?> { null }

/** 신고를 받는 서버에서만 준다. */
@Composable
internal fun rememberReports(controller: AppController): ReportsUi? {
    var served by remember(controller) { mutableStateOf(false) }
    LaunchedEffect(controller) { served = controller.notifyAll() != null }
    val ui = remember(controller) { ReportsUi(controller.appVersion, controller.deviceModel, controller::reportFiles, controller::sendReport) }
    return ui.takeIf { served }
}

/** 피클의 말풍선을 길게 누르면 「답이 이상함」을 묻는다. [own] 이면 그대로 둔다. */
@Composable
internal fun Modifier.reportAnswer(text: String, own: Boolean): Modifier {
    val reports = LocalReports.current
    if (reports == null || own) return this
    val label = stringResource(Res.string.report_bad_answer)
    return pointerInput(text) { detectTapGestures(onLongPress = { reports.picked = text }) }
        .semantics {
            onLongClick(label) {
                reports.picked = text
                true
            }
        }
}

/** 말풍선에서 여는 확인과 신고 화면. 화면 위에 한 번만 둔다. */
@Composable
fun ReportOverlay() {
    val reports = LocalReports.current ?: return
    reports.picked?.let { text ->
        PickleConfirmDialog(
            title = stringResource(Res.string.report_bad_answer),
            confirm = stringResource(Res.string.report_title),
            onConfirm = {
                reports.picked = null
                reports.asking = text
            },
            onDismiss = { reports.picked = null },
        )
    }
    reports.asking?.let { text ->
        PickleDialog(onDismissRequest = { reports.asking = null }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
            Surface(Modifier.fillMaxSize()) {
                SubPage(stringResource(Res.string.report_title), { reports.asking = null }) { ReportScreen(text) }
            }
        }
    }
}
