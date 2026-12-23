package kr.co.sandcorp.pickle.ui.proactive

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.ProactiveServer
import kr.co.sandcorp.pickle.protocol.schedulesEnabled

/** 화면마다 사용자에게 보일 만큼 채워졌는가. 값은 그 화면의 파일에 있다. */
data class ProactiveReady(
    val connections: Boolean = CONNECTIONS_READY,
    val memories: Boolean = MEMORIES_READY,
    val schedules: Boolean = SCHEDULES_READY,
    val explore: Boolean = EXPLORE_READY,
)

data class ProactiveUi(
    val ready: ProactiveReady = ProactiveReady(),
    val server: ProactiveServer? = null,
    /** 서버가 금고의 값을 써야 하는 누름 앞에서 접근을 갱신한다. */
    val keepAccess: suspend () -> Unit = {},
)

val LocalProactive = compositionLocalOf { ProactiveUi() }

/** 서버의 여섯째 조각 기능이 켜져 있다고 답했을 때만 true. 답을 받기 전과 못 받았을 때는 false. */
@Composable
internal fun serverFeatureOn(): Boolean {
    val server = LocalProactive.current.server
    var on by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(server) {
        if (server == null) return@LaunchedEffect
        (server.sessions.authorized { server.api.schedulesEnabled(it) } as? ApiResult.Ok)?.let { on = it.value }
    }
    return on
}

/** 빈 상태 한 줄. */
@Composable
internal fun ProactiveEmpty(text: Int, modifier: Modifier = Modifier.fillMaxSize()) {
    Box(modifier, Alignment.Center) {
        Text(
            stringResource(text),
            modifier = Modifier.fillMaxWidth().padding(PickleTheme.spacing.screenHorizontal),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
    }
}
