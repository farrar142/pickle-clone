package kr.co.sandcorp.pickle.ui.peer

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.semantics.Role
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ApiResult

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
        Load.Loading -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
        Load.Missing -> Centered(stringResource(missing))
        is Load.Failed -> Column(Modifier.fillMaxSize(), Arrangement.Center, Alignment.CenterHorizontally) {
            Note(stringResource(if (s.status == 429) R.string.error_rate_limited else failed))
            TextButton(onClick = loader.reload) { Text(stringResource(R.string.connect_retry)) }
        }
        is Load.Loaded -> content(s.value)
    }
}

@Composable
internal fun Centered(text: String) {
    Box(Modifier.fillMaxSize(), Alignment.Center) { Note(text) }
}

@Composable
internal fun Note(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier = modifier, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
internal fun ErrorText(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.error,
        modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal),
    )
}

/** 목록 한 줄. `onClick` 이 없으면 눌리지 않는다. */
@Composable
internal fun PeerRow(title: String, detail: String? = null, onClick: (() -> Unit)? = null, trailing: (@Composable () -> Unit)? = null) {
    val base = Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget)
    Row(
        (if (onClick != null) base.clickable(role = Role.Button, onClick = onClick) else base)
            .padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
            if (detail != null) Note(detail)
        }
        trailing?.invoke()
    }
}

internal val CONTACT_LEVELS = listOf(
    "stranger" to R.string.level_stranger,
    "acquaintance" to R.string.level_acquaintance,
    "close" to R.string.level_close,
    "all" to R.string.level_all,
)

internal fun levelLabel(level: String): Int = CONTACT_LEVELS.firstOrNull { it.first == level }?.second ?: R.string.level_stranger
