package kr.co.sandcorp.pickle.ui.peer

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.protocol.ApiResult
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.RadioButton
import androidx.compose.ui.semantics.Role
import kr.co.sandcorp.pickle.designsystem.EmptyView
import kr.co.sandcorp.pickle.designsystem.ListRow
import kr.co.sandcorp.pickle.designsystem.LoadFailed
import kr.co.sandcorp.pickle.designsystem.Progress

/** 서버에서 읽는 값 하나의 상태. 주소가 아직 없으면(404) [Missing]. */
internal sealed interface Load<out T> {
    data object Loading : Load<Nothing>
    data object Missing : Load<Nothing>
    data class Failed(val status: Int?) : Load<Nothing>
    data class Loaded<T>(val value: T) : Load<T>
}

internal class Loader<T>(val state: Load<T>, val reload: () -> Unit) {
    val value: T? get() = (state as? Load.Loaded)?.value
}

/** [key] 가 바뀌거나 [LocalContacts] 의 변화 신호가 오면 다시 읽는다. 읽어 둔 값은 다시 읽다 실패해도 남는다. */
@Composable
internal fun <T> rememberLoad(key: Any?, load: suspend () -> ApiResult<T>): Loader<T> {
    var attempt by remember(key) { mutableIntStateOf(0) }
    var state by remember(key) { mutableStateOf<Load<T>>(Load.Loading) }
    val changes = LocalContacts.current?.changes
    LaunchedEffect(key, changes) { changes?.collect { attempt++ } }
    LaunchedEffect(key, attempt) {
        if (state !is Load.Loaded) state = Load.Loading
        val next = when (val r = load()) {
            is ApiResult.Ok -> Load.Loaded(r.value)
            is ApiResult.Failure -> if (r.status == 404) Load.Missing else Load.Failed(r.status)
            is ApiResult.NetworkError -> Load.Failed(null)
        }
        if (next !is Load.Failed || state !is Load.Loaded) state = next
    }
    return Loader(state) { attempt++ }
}

/** 읽는 중·실패를 그리고, 읽었으면 [content]. */
@Composable
internal fun <T> LoadContent(loader: Loader<T>, failed: Int, missing: Int = failed, content: @Composable (T) -> Unit) {
    when (val s = loader.state) {
        Load.Loading -> Box(Modifier.fillMaxSize(), Alignment.Center) { Progress() }
        Load.Missing -> EmptyView(stringResource(missing))
        is Load.Failed -> LoadFailed(stringResource(if (s.status == 429) R.string.error_rate_limited else failed), loader.reload)
        is Load.Loaded -> content(s.value)
    }
}

internal val CONTACT_LEVELS = listOf(
    "stranger" to R.string.level_stranger,
    "acquaintance" to R.string.level_acquaintance,
    "close" to R.string.level_close,
    "all" to R.string.level_all,
)

internal fun levelLabel(level: String): Int = CONTACT_LEVELS.firstOrNull { it.first == level }?.second ?: R.string.level_stranger

/** 그 단계의 상대에게 무엇까지 말하는가(명세 05 §6). */
private fun levelDetail(level: String): Int = when (level) {
    "acquaintance" -> R.string.level_acquaintance_detail
    "close" -> R.string.level_close_detail
    "all" -> R.string.level_all_detail
    else -> R.string.level_stranger_detail
}

/** 단계 고르기 한 줄. */
@Composable
internal fun LevelRow(level: String, selected: Boolean, enabled: Boolean = true, onSelect: () -> Unit) {
    ListRow(
        stringResource(levelLabel(level)),
        Modifier.selectable(selected, enabled = enabled, role = Role.RadioButton, onClick = onSelect),
        detail = stringResource(levelDetail(level)),
        enabled = enabled,
        leading = { RadioButton(selected, onClick = null, enabled = enabled) },
    )
}
