package kr.co.sandcorp.pickle.ui.proactive

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.res.stringResource
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.interpreter.BundleView
import kr.co.sandcorp.pickle.interpreter.Value

/** 스킴이 있는 주소, `www.`, 길이 붙은 도메인. 메일 주소는 남긴다. */
private val LINK = Regex(
    """(?:\b[a-z][a-z0-9+.-]*://|\bmailto:|\bwww\.)[^\s<>()\[\]「」]+|(?<![@\w.-])(?:[a-z0-9-]+\.)+[a-z]{2,}/[^\s<>()\[\]「」]*""",
    RegexOption.IGNORE_CASE,
)

/** 카드 상태의 모든 글에서 링크를 지운다(명세 06 §6). 서버가 지우고 보내지만 앱도 한 번 더 지운다. */
internal fun withoutLinks(value: Value): Value = when (value) {
    is Value.Str -> Value.Str(value.v.replace(LINK, "").trim())
    is Value.Arr -> Value.Arr(value.items.map(::withoutLinks))
    is Value.Obj -> Value.Obj(value.fields.mapValues { withoutLinks(it.value) })
    else -> value
}

/** `briefing-card@1` (#485). 메일·일정의 글이 든 카드는 「바깥에서 온 내용」을 붙인다. */
@Composable
internal fun BriefingCard(card: ProactiveCard) {
    val state = remember(card.state) { withoutLinks(card.state) }
    val external = ((state as? Value.Obj)?.fields?.get("sections") as? Value.Arr)?.items?.isNotEmpty() == true
    Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) {
        BundleView(card.bundle, state, card.now, onAction = {})
        if (external) {
            Text(stringResource(R.string.briefing_external), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
