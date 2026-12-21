package kr.co.sandcorp.pickle.interpreter

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

/** 번들의 `onTap` 동작. */
sealed interface BundleAction {
    data class OpenArtifact(val artifactId: String) : BundleAction
}

private fun ResolvedNode.str(key: String): String = props[key]?.let { v -> if (v is Value.Null) "" else runCatching { stringify(v) }.getOrDefault("") } ?: ""

private fun ResolvedNode.num(key: String): Float? = (props[key] as? Value.Num)?.v?.toFloat()

/** 푼 `onTap` 에서 동작을 읽는다. 모르는 동작이거나 인자가 비면 null(눌러도 아무 일 없음). */
internal fun ResolvedNode.action(): BundleAction? {
    val tap = props["onTap"] as? Value.Obj ?: return null
    if ((tap.fields["action"] as? Value.Str)?.v != "openArtifact") return null
    val id = (tap.fields["artifactId"] as? Value.Str)?.v?.takeIf { it.isNotEmpty() } ?: return null
    return BundleAction.OpenArtifact(id)
}

/** 번들을 상태·현재 시각으로 풀어 그린다. 숨겨야 하는 번들이면 아무것도 그리지 않는다. */
@Composable
fun BundleView(bundle: Bundle, state: Value, now: String, onAction: (BundleAction) -> Unit, modifier: Modifier = Modifier) {
    val resolved = remember(bundle, state, now) { resolveBundle(bundle, state, now) }
    resolved?.let { RenderNode(it, onAction, modifier) }
}

@Composable
fun RenderNode(node: ResolvedNode, onAction: (BundleAction) -> Unit, modifier: Modifier = Modifier) {
    val spacing = (node.num("spacing") ?: 0f).dp
    when (node.type) {
        "Column" -> Column(modifier, verticalArrangement = Arrangement.spacedBy(spacing)) { Children(node, onAction) }
        "Row" -> Row(
            modifier,
            horizontalArrangement = Arrangement.spacedBy(spacing),
            verticalAlignment = when (node.str("align")) {
                "start" -> Alignment.Top
                "end" -> Alignment.Bottom
                else -> Alignment.CenterVertically
            },
        ) { Children(node, onAction) }
        "Card" -> {
            val action = node.action()
            val tap = if (action != null) modifier.clickable { onAction(action) } else modifier
            Card(tap.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) { Children(node, onAction) }
            }
        }
        "Text" -> {
            val text = node.str("text")
            when (node.str("style")) {
                "title" -> Text(text, modifier, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                "caption" -> Text(text, modifier, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                else -> Text(text, modifier, style = MaterialTheme.typography.bodyMedium)
            }
        }
        "Icon" -> Text(node.str("emoji"), modifier, style = MaterialTheme.typography.titleLarge)
        "Spacer" -> Spacer(modifier.size((node.num("size") ?: 0f).dp))
        "Divider" -> HorizontalDivider(modifier)
        "Progress" ->
            if ((node.props["indeterminate"] as? Value.Bool)?.v == false) LinearProgressIndicator(modifier = modifier)
            else CircularProgressIndicator(modifier)
        "FileCard" -> {
            val action = node.action()
            val tap = if (action != null) modifier.clickable { onAction(action) } else modifier
            Card(tap.fillMaxWidth()) {
                Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("📄", style = MaterialTheme.typography.titleLarge)
                    Column {
                        Text(node.str("name"), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold)
                        val size = node.props["size"]
                        // 그리는 중의 식 오류가 앱을 죽이면 안 된다: 크기를 못 읽으면 비워 둔다.
                        val sizeText = if (size is Value.Num) runCatching { (callFunction("fmtBytes", listOf(size)) as Value.Str).v }.getOrDefault("") else node.str("size")
                        Text(
                            listOf(node.str("mime"), sizeText).filter { it.isNotEmpty() }.joinToString(" · "),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun Children(node: ResolvedNode, onAction: (BundleAction) -> Unit) {
    node.children?.forEach { RenderNode(it, onAction) }
}
