package app.pickleclone.ui

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.CardState
import app.pickleclone.designsystem.CodeBlock
import app.pickleclone.designsystem.DecisionButtons
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.StatusCard
import app.pickleclone.designsystem.Text
import app.pickleclone.designsystem.breakAtSeparators
import app.pickleclone.designsystem.revealText
import app.pickleclone.protocol.AppGrantCard
import app.pickleclone.protocol.AppGrantStatement
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ScreenActCard
import app.pickleclone.protocol.ScreenActStatement
import app.pickleclone.protocol.ScreenCard
import app.pickleclone.protocol.ScreenPreview
import app.pickleclone.protocol.appGrantMessage
import app.pickleclone.protocol.inputHash
import app.pickleclone.protocol.parseScreenCard
import app.pickleclone.protocol.screenActMessage
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.pc_app_location
import app.pickleclone.ui.resources.pc_app_name
import app.pickleclone.ui.resources.pc_app_no_publisher
import app.pickleclone.ui.resources.pc_app_power
import app.pickleclone.ui.resources.pc_app_publisher
import app.pickleclone.ui.resources.pc_app_sees
import app.pickleclone.ui.resources.pc_card_allow
import app.pickleclone.ui.resources.pc_card_app_grant
import app.pickleclone.ui.resources.pc_card_approve
import app.pickleclone.ui.resources.pc_card_press
import app.pickleclone.ui.resources.pc_card_type
import app.pickleclone.ui.resources.pc_screen_empty
import app.pickleclone.ui.resources.pc_screen_field
import app.pickleclone.ui.resources.pc_screen_field_unnamed
import app.pickleclone.ui.resources.pc_screen_locked
import app.pickleclone.ui.resources.pc_screen_preview
import app.pickleclone.ui.resources.pc_screen_preview_failed
import app.pickleclone.ui.resources.pc_screen_program
import app.pickleclone.ui.resources.pc_screen_resume
import app.pickleclone.ui.resources.pc_screen_selected
import app.pickleclone.ui.resources.pc_screen_stop
import app.pickleclone.ui.resources.pc_screen_target
import app.pickleclone.ui.resources.pc_screen_target_unknown
import app.pickleclone.ui.resources.pc_screen_typed
import app.pickleclone.ui.resources.pc_screen_window
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

/** 화면 도구의 카드 상태: 화면에 그릴 [card] 와, 같은 값으로 만든 서명할 글 [message]. */
internal data class PcScreenRequest(
    val pcId: String,
    val tool: String,
    val reasons: List<String>,
    val nonce: String,
    val expiresAt: Long,
    val card: ScreenCard,
    val message: String,
)

/** 서명할 수 있는 꼴이 아니면 null. */
internal fun pcScreenRequest(raw: JsonElement?): PcScreenRequest? {
    val o = raw as? JsonObject ?: return null
    fun string(key: String) = (o[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
    fun long(key: String) = (o[key] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toLongOrNull()
    val card = (o["screen"] as? JsonObject)?.let(::parseScreenCard) ?: return null
    val pcId = string("pcId") ?: return null
    val tool = string("tool") ?: return null
    val nonce = string("nonce") ?: return null
    val expiresAt = long("expiresAt") ?: return null
    val reasons = (o["reasons"] as? JsonArray ?: return null).map { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: return null }
    val message = runCatching {
        when (card) {
            is AppGrantCard -> appGrantMessage(AppGrantStatement(pcId, card, nonce, expiresAt))
            is ScreenActCard -> screenActMessage(
                ScreenActStatement(pcId, string("taskId")!!, long("seq")!!, tool, inputHash(o["input"] as JsonObject), reasons, card, nonce, expiresAt),
            )
        }
    }.getOrNull() ?: return null
    return PcScreenRequest(pcId, tool, reasons, nonce, expiresAt, card, message)
}

/** 이 앱이 모르는 도구면 null 이고 허락할 수 없다. */
private fun titleFor(request: PcScreenRequest): StringResource? = when (request.card) {
    is AppGrantCard -> Res.string.pc_card_app_grant
    is ScreenActCard -> when (request.tool) {
        "screen_type" -> Res.string.pc_card_type
        "screen_press", "screen_key", "screen_click" -> Res.string.pc_card_press
        else -> null
    }
}

/** 한 줄 값. 화면·파일이 준 글의 줄바꿈은 다른 칸처럼 보일 수 있어 한 칸으로 바꾼다. */
private fun oneLine(value: String): String = revealText(value.replace(Regex("[\\s\\u0085\\u2028\\u2029]+"), " ").trim()).text

/** 창 그림을 받는 형편. */
private enum class Preview { Loading, Failed }

/** 프로그램 허락 카드와 보내기 전 카드(명세 10 §5·§7). 서명하는 값으로만 그린다. */
@Composable
internal fun PcScreenCard(
    card: JsonObject,
    requestId: String?,
    chat: ChatState,
    now: String,
    armed: () -> Boolean,
    modifier: Modifier,
    onDeny: () -> Unit,
) {
    val ui = LocalPcs.current
    val request = remember(card["pc"]) { pcScreenRequest(card["pc"]) }
    val seen = remember(request) { mutableStateMapOf<Int, Boolean>() }
    val act = request?.card as? ScreenActCard
    val open = (card["status"] as? JsonPrimitive)?.content == "open"
    val wanted = act?.preview?.takeIf { open }
    val image = wanted?.let { ui?.previews?.get(it) }
    var preview by remember(wanted) { mutableStateOf(Preview.Loading) }
    LaunchedEffect(ui, wanted) {
        if (ui == null || wanted == null || wanted in ui.previews) return@LaunchedEffect
        val bitmap = ui.links.preview(wanted.id, wanted.sha256)?.let { decode(it) }
        if (bitmap == null) preview = Preview.Failed else ui.previews[wanted] = bitmap
    }
    // 화면 내용이라 답이 끝난 카드의 그림은 들고 있지 않는다.
    LaunchedEffect(open) { if (!open) act?.preview?.let { ui?.previews?.remove(it) } }

    // 긴 값은 끝까지 본 뒤에 승인한다.
    val long = act?.let { c -> c.fields.map { it.value } + c.typed }.orEmpty()
    PcAskCard(
        card, requestId, chat, now, armed, modifier, onDeny,
        pcId = request?.pcId,
        expiresAt = request?.expiresAt,
        title = request?.let(::titleFor),
        approve = if (act == null) Res.string.pc_card_allow else Res.string.pc_card_approve,
        seenAll = long.indices.all { long[it].isEmpty() || seen[it] == true },
        onApprove = { id -> request?.let { ui?.approve(id, it) } },
        blocked = Res.string.pc_screen_preview_failed.takeIf { wanted != null && image == null && preview == Preview.Failed },
        ready = wanted == null || image != null,
    ) {
        when (val shown = request?.card) {
            is AppGrantCard -> AppGrant(shown)
            is ScreenActCard -> ScreenAct(shown, request.reasons, wanted, image, preview) { seen[it] = true }
            null -> Unit
        }
    }
}

@Composable
private fun AppGrant(card: AppGrantCard) {
    PcValue(stringResource(Res.string.pc_app_name)) { Text(oneLine(card.name), style = MaterialTheme.typography.bodyLarge) }
    PcValue(stringResource(Res.string.pc_app_publisher)) {
        Text(if (card.publisher.isEmpty()) stringResource(Res.string.pc_app_no_publisher) else oneLine(card.publisher), style = MaterialTheme.typography.bodyLarge)
    }
    if (card.location.isNotEmpty()) {
        PcValue(stringResource(Res.string.pc_app_location)) { Text(breakAtSeparators(revealText(card.location)).text, style = MaterialTheme.typography.bodyMedium) }
    }
    Text(stringResource(Res.string.pc_app_sees), style = MaterialTheme.typography.bodyMedium)
    Text(stringResource(Res.string.pc_app_power), style = MaterialTheme.typography.bodyMedium)
}

@Composable
private fun ScreenAct(card: ScreenActCard, reasons: List<String>, wanted: ScreenPreview?, image: ImageBitmap?, preview: Preview, onSeen: (Int) -> Unit) {
    PcReasons(reasons)
    PcValue(stringResource(Res.string.pc_screen_program)) { Text(oneLine(card.program), style = MaterialTheme.typography.bodyLarge) }
    PcValue(stringResource(Res.string.pc_screen_window)) { Text(oneLine(card.windowTitle), style = MaterialTheme.typography.bodyLarge) }
    PcValue(stringResource(Res.string.pc_screen_target)) {
        Text(if (card.target.isEmpty()) stringResource(Res.string.pc_screen_target_unknown) else oneLine(card.target), style = MaterialTheme.typography.bodyLarge)
    }
    card.fields.forEachIndexed { i, field ->
        val name = oneLine(field.name)
        val label = if (name.isEmpty()) stringResource(Res.string.pc_screen_field_unnamed) else stringResource(Res.string.pc_screen_field, name)
        PcValue(label) {
            if (field.value.isEmpty()) Text(stringResource(Res.string.pc_screen_empty), style = MaterialTheme.typography.bodyMedium)
            else CodeBlock(field.value, onSeenEnd = { onSeen(i) })
        }
    }
    if (card.selected.isNotEmpty()) {
        PcValue(stringResource(Res.string.pc_screen_selected)) {
            for (item in card.selected) Text(oneLine(item), style = MaterialTheme.typography.bodyLarge)
        }
    }
    if (card.typed.isNotEmpty()) {
        PcValue(stringResource(Res.string.pc_screen_typed)) { CodeBlock(card.typed, onSeenEnd = { onSeen(card.fields.size) }) }
    }
    if (wanted != null && (image != null || preview == Preview.Loading)) {
        PcValue(stringResource(Res.string.pc_screen_preview)) {
            if (image == null) Box(Modifier.fillMaxWidth(), Alignment.Center) { Progress(small = true) }
            else PreviewImage(image, wanted.rect)
        }
    }
}

/** 창 그림에 누를 곳을 두른다. 누르면 크게 보며 밀어 본다. */
@Composable
private fun PreviewImage(image: ImageBitmap, rect: List<Long>) {
    var large by remember { mutableStateOf(false) }
    val description = stringResource(Res.string.pc_screen_preview)
    val mark = MaterialTheme.colorScheme.error
    val stroke = PickleTheme.sizes.markBar
    val marked = Modifier.drawWithContent {
        drawContent()
        val scale = size.width / image.width
        val (x, y, w, h) = rect
        drawRect(mark, Offset(x * scale, y * scale), Size(w * scale, h * scale), style = Stroke(stroke.toPx()))
    }
    Image(
        image, description,
        Modifier.fillMaxWidth().aspectRatio(image.width.toFloat() / image.height).clickable(role = Role.Button) { large = true }.then(marked),
        contentScale = ContentScale.FillWidth,
    )
    if (large) {
        Dialog({ large = false }, DialogProperties(usePlatformDefaultWidth = false)) {
            val size = with(LocalDensity.current) { Modifier.requiredSize((image.width * 2).toDp(), (image.height * 2).toDp()) }
            Box(Modifier.fillMaxSize().clickable { large = false }.verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState())) {
                Image(image, description, size.then(marked), contentScale = ContentScale.FillBounds)
            }
        }
    }
}

/** 그림이 아니거나 터무니없이 크면 null. */
private suspend fun decode(bytes: ByteArray): ImageBitmap? = withContext(Dispatchers.Default) {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth !in 1..MAX_PREVIEW_SIDE || bounds.outHeight !in 1..MAX_PREVIEW_SIDE) return@withContext null
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
}

/** PC 는 긴 변을 1568px 까지 줄인다(명세 10 §9). */
private const val MAX_PREVIEW_SIDE = 4096

/**
 * 잠김 카드의 틀(명세 10 §11). 대기 종류의 꼴이 정해지면(조각 9) 채팅의 카드 갈래에 붙인다.
 */
@Composable
internal fun PcLockedCard(enabled: Boolean, onResume: () -> Unit, onStop: () -> Unit, modifier: Modifier = Modifier) {
    StatusCard(CardState.Ask, modifier) {
        Text(stringResource(Res.string.pc_screen_locked), style = MaterialTheme.typography.titleMedium)
        DecisionButtons(
            approve = stringResource(Res.string.pc_screen_resume),
            onApprove = onResume,
            reject = stringResource(Res.string.pc_screen_stop),
            onReject = onStop,
            enabled = enabled,
        )
    }
}
