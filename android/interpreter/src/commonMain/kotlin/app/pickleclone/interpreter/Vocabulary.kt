package app.pickleclone.interpreter

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import app.pickleclone.designsystem.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextDecoration
import org.jetbrains.compose.resources.painterResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.QuoteBlock
import app.pickleclone.designsystem.ResultKind
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.designsystem.FileName
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.isLargeText

/** 번들의 `onTap` 동작. */
sealed interface BundleAction {
    data class OpenArtifact(val artifactId: String) : BundleAction

    data class AnswerPermission(val requestId: String, val optionId: String) : BundleAction

    /** 피클끼리 대화의 확인 답. */
    data class AnswerPeer(val proposalId: String, val version: Int, val approve: Boolean) : BundleAction

    data class OpenPeer(val errandId: String) : BundleAction

    /** 연결 카드의 단추(명세 06). */
    data class OpenConnect(val actionId: String, val provider: String) : BundleAction

    /** [cardVersion]·[wanted] 는 실제 전화 카드만 싣는다. [wanted] 는 누른 버튼의 때(`now`·`morning`·`nightNow`). */
    data class ApproveAction(val actionId: String, val version: Int, val cardVersion: Int? = null, val wanted: String? = null) : BundleAction

    data class DismissAction(val actionId: String, val version: Int) : BundleAction

    /** `http`·`https` 주소만. */
    data class OpenUrl(val url: String) : BundleAction

    /** 화면 카드의 단추(명세 16 §3). [target] 을 모르는 앱은 단추를 그리지 않는다. */
    data class OpenScreen(val target: String, val contactId: String? = null, val query: String? = null) : BundleAction
}

/** 번들의 `Switch` 값. 카드 state 가 아니라 화면이 들고 있다. */
private class Switches(val on: Map<String, Boolean>, val toggle: (String, Boolean) -> Unit, val below: @Composable (String) -> Unit)

/** 파일 카드에 보일 종류 이름. 앱이 보관함과 같은 이름을 넣는다. */
val LocalFileKind = compositionLocalOf<@Composable (mime: String, name: String) -> String> { { mime, _ -> mime } }

private val LocalSwitches = compositionLocalOf { Switches(emptyMap(), { _, _ -> }, {}) }

/** 지금 누를 수 없는 버튼 동작(보낸 답을 기다리는 중). */
private val LocalBlocked = compositionLocalOf<(BundleAction) -> Boolean> { { false } }

/** 상태 머리띠 카드 안에 그리는 번들. [ask] 는 아직 답하지 않은 카드라 묶음 사이에 줄을 긋는다. */
data class BundleFrame(
    val ask: Boolean,
    /** 줄과 긴 여백을 덜어, 카드 아래 버튼까지 한 화면에 가깝게 둔다. */
    val compact: Boolean = false,
)

private val LocalFrame = compositionLocalOf<BundleFrame?> { null }

/** 머리띠 카드의 「이름 · 값」 줄 안. */
private val LocalPair = compositionLocalOf { false }

private fun ResolvedNode.str(key: String): String = props[key]?.let { v -> if (v is Value.Null) "" else runCatching { stringify(v) }.getOrDefault("") } ?: ""

private fun ResolvedNode.num(key: String): Float? = (props[key] as? Value.Num)?.v?.toFloat()

/** 푼 `onTap` 에서 동작을 읽는다. 모르는 동작이거나 인자가 비면 null(눌러도 아무 일 없음). */
internal fun ResolvedNode.action(): BundleAction? {
    val tap = props["onTap"] as? Value.Obj ?: return null
    fun arg(key: String) = (tap.fields[key] as? Value.Str)?.v?.takeIf { it.isNotEmpty() }
    return when (arg("action")) {
        "openArtifact" -> arg("artifactId")?.let { BundleAction.OpenArtifact(it) }
        "answerPermission" -> {
            val requestId = arg("requestId") ?: return null
            val optionId = arg("optionId") ?: return null
            BundleAction.AnswerPermission(requestId, optionId)
        }
        "answerPeer" -> {
            val proposalId = arg("proposalId") ?: return null
            val version = (tap.fields["version"] as? Value.Num)?.v?.toInt() ?: return null
            val approve = (tap.fields["approve"] as? Value.Bool)?.v ?: return null
            BundleAction.AnswerPeer(proposalId, version, approve)
        }
        "openPeer" -> arg("errandId")?.let { BundleAction.OpenPeer(it) }
        "openConnect" -> {
            val actionId = arg("actionId") ?: return null
            arg("provider")?.let { BundleAction.OpenConnect(actionId, it) }
        }
        "approveAction", "dismissAction" -> {
            val actionId = arg("actionId") ?: return null
            val version = (tap.fields["version"] as? Value.Num)?.v?.toInt() ?: return null
            if (arg("action") != "approveAction") return BundleAction.DismissAction(actionId, version)
            BundleAction.ApproveAction(actionId, version, (tap.fields["cardVersion"] as? Value.Num)?.v?.toInt(), arg("when"))
        }
        "openScreen" -> arg("target")?.let { BundleAction.OpenScreen(it, arg("contactId"), arg("query")) }
        "openUrl" -> arg("url")?.takeIf { it.startsWith("https://") || it.startsWith("http://") }?.let { BundleAction.OpenUrl(it) }
        else -> null
    }
}

/** 번들을 상태·현재 시각으로 풀어 그린다. 숨겨야 하는 번들이면 아무것도 그리지 않는다. */
@Composable
fun BundleView(
    bundle: Bundle,
    state: Value,
    now: String,
    onAction: (BundleAction) -> Unit,
    modifier: Modifier = Modifier,
    blocked: (BundleAction) -> Boolean = { false },
    /** 있으면 `Card` 는 면을 그리지 않는다: 부른 쪽의 카드가 바탕이다. */
    frame: BundleFrame? = null,
    /** 이 화면이 그릴 줄 아는 type. 빼면 그 노드는 `fallback` 을 그린다(옛 앱과 같다). */
    types: Set<String> = KNOWN_TYPES,
    /** `Switch` 의 켜짐(이름으로). 없으면 꺼짐. */
    switches: Map<String, Boolean> = emptyMap(),
    onSwitch: (String, Boolean) -> Unit = { _, _ -> },
    /** `Switch` 바로 아래에 화면이 더 그릴 것. */
    belowSwitch: @Composable (String) -> Unit = {},
) {
    val resolved = remember(bundle, state, now, types) { resolveBundle(bundle, state, now, types) }
    resolved?.let { CompositionLocalProvider(LocalBlocked provides blocked, LocalFrame provides frame, LocalSwitches provides Switches(switches, onSwitch, belowSwitch)) { RenderNode(it, onAction, modifier) } }
}

/** 색·글꼴·모양·여백은 모두 PickleTheme 토큰에서 읽는다. spacing·size 만 번들이 주는 dp 값이다. */
@Composable
fun RenderNode(node: ResolvedNode, onAction: (BundleAction) -> Unit, modifier: Modifier = Modifier) {
    val spacing = (node.num("spacing") ?: 0f).dp
    val frame = LocalFrame.current
    when (node.type) {
        "Column" -> if (node.str("style") == "quote") {
            val children = node.children.orEmpty()
            QuoteBlock(children.firstOrNull()?.str("text").orEmpty(), modifier) { children.drop(1).forEach { RenderNode(it, onAction) } }
        } else {
            val table = frame != null && node.isRows()
            val ruled = table && frame?.ask == true && !frame.compact
            if (ruled) Rule()
            val gap = when {
                !table -> spacing
                frame?.compact == true -> PickleTheme.spacing.xs
                else -> PickleTheme.spacing.md
            }
            Column(modifier, verticalArrangement = Arrangement.spacedBy(gap)) { Children(node, onAction) }
            // 금액 줄이 있으면 버튼과의 사이는 금액이 가른다.
            if (ruled && !node.hasAmount()) Rule()
        }
        "PeerActions", "PendingActions", "PhoneActions", "RealPhoneActions", "ScreenActions" -> Column(modifier, verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.cardGap)) { Children(node, onAction) }
        "Row" -> {
            val amount = node.children?.any { it.str("style") == "amount" } == true
            if (frame?.ask == true && amount) Rule()
            val pair = frame != null && node.children?.firstOrNull()?.str("style") == "caption"
            // 큰 글씨에서는 이름을 값 위에 놓는다: 옆에 두면 값의 폭이 좁아 낱말 가운데에서 줄이 바뀐다.
            if (pair && !amount && isLargeText()) {
                Column(modifier) { CompositionLocalProvider(LocalPair provides true) { Children(node, onAction) } }
            } else Row(
                if (amount) modifier.fillMaxWidth() else modifier,
                horizontalArrangement = Arrangement.spacedBy(if (frame == null) spacing else PickleTheme.spacing.lg),
                verticalAlignment = when (node.str("align")) {
                    "start" -> Alignment.Top
                    "end" -> Alignment.Bottom
                    else -> Alignment.CenterVertically
                },
            ) {
                CompositionLocalProvider(LocalPair provides pair) { RowChildren(node, onAction) }
            }
        }
        "Card" -> if (frame != null) {
            Column(modifier, verticalArrangement = Arrangement.spacedBy(if (frame.compact) PickleTheme.spacing.sm else PickleTheme.spacing.md)) { Children(node, onAction) }
        } else BundleCard(node, onAction, modifier) {
            Column(
                Modifier.padding(PickleTheme.spacing.cardPadding),
                verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.cardGap),
            ) { Children(node, onAction) }
        }
        "Switch" -> Column(modifier) {
            BundleSwitch(node, Modifier)
            LocalSwitches.current.below(node.str("name"))
        }
        "Text" -> {
            val text = node.str("text")
            val tap = node.action()
            @Suppress("NAME_SHADOWING")
            val modifier = if (tap != null) modifier.clickable { onAction(tap) } else modifier
            // 머리띠로 옮긴 글은 빈 줄을 남기지 않는다.
            if (text.isNotEmpty() || frame == null) when (node.str("style")) {
                "title" -> Text(text, modifier, style = if (frame != null) MaterialTheme.typography.titleLarge else MaterialTheme.typography.titleMedium)
                "amount" -> Text(text, modifier, style = PickleTheme.type.amount, textAlign = TextAlign.End)
                "resultAnswered" -> ResultLine(ResultKind.Answered, text, modifier)
                "resultOk" -> ResultLine(ResultKind.Succeeded, text, modifier)
                "resultNo" -> ResultLine(ResultKind.Declined, text, modifier)
                "resultFail" -> ResultLine(ResultKind.Failed, text, modifier)
                "caption" -> Text(text, modifier, style = if (LocalPair.current) MaterialTheme.typography.bodyLarge else MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                "link" -> Text(text, modifier, style = MaterialTheme.typography.bodyLarge.copy(textDecoration = TextDecoration.Underline), color = MaterialTheme.colorScheme.primary)
                // 번호는 줄을 바꾸지 않는다.
                "number" -> Text(text, modifier, style = MaterialTheme.typography.titleMedium, softWrap = false, maxLines = 1)
                "negative" -> Text(text, modifier, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
                else -> Text(
                    text,
                    modifier,
                    style = when {
                        LocalPair.current -> MaterialTheme.typography.titleMedium
                        frame != null -> MaterialTheme.typography.bodyLarge
                        else -> MaterialTheme.typography.bodyMedium
                    },
                )
            }
        }
        "Button", "NightCallButton" -> BundleButton(node, onAction, modifier)
        "SecretForm", "Takeover" -> Text(
            when (exprLanguage) {
                "en" -> "Please update the app"
                "ja" -> "アプリを更新してください"
                "zh-Hant" -> "請更新 App"
                "tr" -> "Lütfen uygulamayı güncelle"
                else -> "앱을 업데이트해 주세요"
            }, modifier, style = MaterialTheme.typography.bodyMedium)
        "Icon" -> if (frame == null) Text(node.str("emoji"), modifier, style = MaterialTheme.typography.titleLarge)
        "Spacer" -> Spacer(modifier.size((node.num("size") ?: 0f).dp))
        "Divider" -> HorizontalDivider(modifier, thickness = PickleTheme.sizes.divider, color = MaterialTheme.colorScheme.outlineVariant)
        "Progress" ->
            if ((node.props["indeterminate"] as? Value.Bool)?.v == false) {
                LinearProgressIndicator(
                    modifier = modifier,
                    color = MaterialTheme.colorScheme.primary,
                    trackColor = MaterialTheme.colorScheme.surfaceVariant,
                )
            } else {
                CircularProgressIndicator(
                    modifier.size(PickleTheme.sizes.iconMd),
                    color = MaterialTheme.colorScheme.primary,
                    strokeWidth = PickleTheme.sizes.progressStroke,
                )
            }
        "FileCard" -> BundleCard(node, onAction, modifier) {
            Row(
                Modifier.padding(PickleTheme.spacing.cardPadding),
                horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                FileBadge(node.str("mime"))
                Column(Modifier.weight(1f)) {
                    FileName(node.str("name"), MaterialTheme.typography.titleSmall)
                    val size = node.props["size"]
                    // 그리는 중의 식 오류가 앱을 죽이면 안 된다: 크기를 못 읽으면 비워 둔다.
                    val sizeText = if (size is Value.Num) runCatching { (callFunction("fmtBytes", listOf(size)) as Value.Str).v }.getOrDefault("") else node.str("size")
                    Text(
                        listOf(LocalFileKind.current(node.str("mime"), node.str("name")), sizeText).filter { it.isNotEmpty() }.joinToString(" · "),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (node.action() != null) {
                    Icon(
                        painterResource(PickleIcons.ChevronRight),
                        contentDescription = null,
                        modifier = Modifier.size(PickleTheme.sizes.iconMd),
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

/** 켜고 끄는 줄. 줄 어디를 눌러도 바뀐다. */
@Composable
private fun BundleSwitch(node: ResolvedNode, modifier: Modifier) {
    val switches = LocalSwitches.current
    val name = node.str("name")
    val checked = switches.on[name] == true
    Row(
        modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).toggleable(value = checked, role = Role.Switch) { switches.toggle(name, it) },
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(node.str("text"), Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
        Switch(checked = checked, onCheckedChange = null)
    }
}

/** 카드 아래 선택 버튼. `style: secondary` 는 테두리만, 나머지는 채운 버튼. */
@Composable
private fun BundleButton(node: ResolvedNode, onAction: (BundleAction) -> Unit, modifier: Modifier) {
    val action = node.action()
    PickleButton(
        node.str("text"),
        { action?.let(onAction) },
        modifier.fillMaxWidth(),
        when {
            node.str("style") != "secondary" -> ButtonKind.Primary
            // 용건 화면으로 가는 「자세히」는 글자 링크다. 번들은 그대로라 옛 앱은 테두리 버튼으로 그린다.
            action is BundleAction.OpenPeer -> ButtonKind.Text
            else -> ButtonKind.Outline
        },
        enabled = action != null && !LocalBlocked.current(action),
    )
}

/** 작업 카드·파일 카드 바탕: 피클 말풍선과 같은 면, 그림자 없음. */
@Composable
private fun BundleCard(node: ResolvedNode, onAction: (BundleAction) -> Unit, modifier: Modifier, content: @Composable () -> Unit) {
    val action = node.action()
    val shape = PickleTheme.shapes.card
    val tap = if (action != null) modifier.clip(shape).clickable { onAction(action) } else modifier
    Surface(
        tap.fillMaxWidth(),
        shape = shape,
        color = PickleTheme.colors.bubbleAgent,
        contentColor = PickleTheme.colors.onBubbleAgent,
        tonalElevation = PickleTheme.elevation.flat,
    ) { content() }
}

/** 파일 종류 표지. 그림이면 그림 아이콘, 나머지는 문서 아이콘. */
@Composable
fun FileBadge(mime: String) {
    Box(
        Modifier
            .size(PickleTheme.sizes.fileBadge)
            .background(MaterialTheme.colorScheme.primaryContainer, MaterialTheme.shapes.medium),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            painterResource(if (mime.startsWith("image/")) PickleIcons.FileImage else PickleIcons.File),
            contentDescription = null,
            modifier = Modifier.size(PickleTheme.sizes.icon),
            tint = MaterialTheme.colorScheme.onPrimaryContainer,
        )
    }
}

/**
 * 행의 자식: 글이 가장 긴 칸만 남은 폭을 쓰며 줄을 바꾸고(`weight(fill=false)`), 나머지 칸(라벨·이모지·「· 0:23」)은 제 폭을 먼저 잡는다.
 * 그렇지 않으면 긴 글이 폭을 다 가져가 옆 칸이 0 폭이 되어 겹치거나 한 글자 폭으로 쪼개진다(리뷰 N1, #176).
 * 제 폭을 잡는 칸도 남은 폭의 절반은 넘지 않는다(큰 글씨에서 긴 칸이 사라지지 않게).
 */
@Composable
private fun RowScope.RowChildren(node: ResolvedNode, onAction: (BundleAction) -> Unit) {
    val children = node.children ?: return
    val longest = children.indices.maxByOrNull { children[it].str("text").length } ?: return
    children.forEachIndexed { i, child ->
        // 이름은 값의 첫 줄에 맞춘다.
        val baseline = if (LocalPair.current && node.str("align") == "" && children.none { it.str("style") == "amount" }) Modifier.alignByBaseline() else Modifier
        val modifier = baseline.then(when {
            child.str("style") == "amount" -> Modifier.weight(1f)
            i == longest && children.none { it.str("style") == "amount" } -> Modifier.weight(1f, fill = false)
            else -> Modifier.atMostHalf()
        })
        RenderNode(child, onAction, modifier)
    }
}


private fun Modifier.atMostHalf() = layout { measurable, constraints ->
    val max = if (constraints.hasBoundedWidth) (constraints.maxWidth / 2).coerceAtLeast(constraints.minWidth) else constraints.maxWidth
    val placeable = measurable.measure(constraints.copy(maxWidth = max))
    layout(placeable.width, placeable.height) { placeable.place(0, 0) }
}

@Composable
private fun Children(node: ResolvedNode, onAction: (BundleAction) -> Unit) {
    node.children?.forEach { RenderNode(it, onAction) }
}

/** 줄만 담은 묶음(이름·값 표). */
private fun ResolvedNode.isRows(): Boolean = !children.isNullOrEmpty() && children!!.all { it.type == "Row" }

private fun ResolvedNode.hasAmount(): Boolean = str("style") == "amount" || children.orEmpty().any { it.hasAmount() }

@Composable
private fun Rule() = HorizontalDivider(thickness = PickleTheme.sizes.divider, color = MaterialTheme.colorScheme.outlineVariant)
