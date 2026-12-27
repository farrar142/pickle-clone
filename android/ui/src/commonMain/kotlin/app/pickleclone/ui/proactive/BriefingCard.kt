package app.pickleclone.ui.proactive

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.BundleView
import app.pickleclone.interpreter.Value
import app.pickleclone.ui.BundleCardFrame
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.briefing_external
import org.jetbrains.compose.resources.stringResource

/** 스킴이 있는 주소, `www.`, 길이 붙은 도메인. 메일 주소는 남긴다. */
private val LINK = Regex(
    """(?:\b[a-z][a-z0-9+.-]*://|\bmailto:|\bwww\.)[^\s<>()\[\]「」]+|(?<![@\w.-])(?:[a-z0-9-]+\.)+[a-z]{2,}/[^\s<>()\[\]「」]*""",
    RegexOption.IGNORE_CASE,
)

/** 카드 상태의 모든 글에서 링크를 지운다(명세 06 §6). 서버가 지우고 보내지만 앱도 한 번 더 지운다. */
fun withoutLinks(value: Value): Value = when (value) {
    is Value.Str -> Value.Str(value.v.replace(LINK, "").trim())
    is Value.Arr -> Value.Arr(value.items.map(::withoutLinks))
    is Value.Obj -> Value.Obj(value.fields.mapValues { withoutLinks(it.value) })
    else -> value
}

/** `briefing-card@1` (#485). 메일·일정의 글이 든 카드는 「바깥에서 온 내용」을 붙인다. */
@Composable
fun BriefingCard(card: ProactiveCard) {
    val state = remember(card.state) { withoutLinks(card.state) }
    val external = ((state as? Value.Obj)?.fields?.get("sections") as? Value.Arr)?.items?.isNotEmpty() == true
    BundleCardFrame(status = null) { frame ->
        BundleView(card.bundle, state, card.now, onAction = {}, frame = frame)
        // 새 번들은 바깥 글마다 출처를 붙인다.
        if (external && card.bundle.version < 2) {
            Text(stringResource(Res.string.briefing_external), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
