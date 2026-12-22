package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import kr.co.sandcorp.pickle.designsystem.Text
import androidx.compose.ui.res.painterResource
import kr.co.sandcorp.pickle.designsystem.PickleIcons
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import kotlinx.coroutines.delay
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.interpreter.Bundle
import kr.co.sandcorp.pickle.interpreter.BundleAction
import kr.co.sandcorp.pickle.interpreter.BundleView
import kr.co.sandcorp.pickle.interpreter.FileBadge
import kr.co.sandcorp.pickle.interpreter.formatBytes
import kr.co.sandcorp.pickle.interpreter.parseBundle
import kr.co.sandcorp.pickle.interpreter.toValue
import kr.co.sandcorp.pickle.protocol.BundleStore
import kr.co.sandcorp.pickle.protocol.ChatItem
import kr.co.sandcorp.pickle.protocol.ChatState
import kr.co.sandcorp.pickle.R
import androidx.compose.ui.res.stringResource
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/** 채팅 안 카드가 쓰는 것: 번들 모음, 지금(서버 시각 기준), 카드 안 동작. */
data class CardsUi(
    val bundles: Map<String, Bundle> = emptyMap(),
    /** 식의 `now`(ISO 8601 UTC). 1초마다 바뀐다. */
    val now: String = NOW_FORMAT.format(Instant.EPOCH),
    val onOpenArtifact: (artifactId: String, name: String?) -> Unit = { _, _ -> },
    val onAnswerPermission: (requestId: String, optionId: String) -> Unit = { _, _ -> },
)

private val NOW_FORMAT: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

/**
 * 채팅에 있는 카드의 번들을 받아 두고(처음 쓸 때와 연결이 새로 붙을 때마다 ETag 로 확인), 1초마다 `now` 를 서버 시각으로 맞춰 올린다.
 * 카드가 하나도 없으면 시계를 돌리지 않는다. 시험은 [deviceNow] 로 시각을 정한다.
 */
@Composable
fun rememberCardsUi(state: ChatState, store: BundleStore, deviceNow: () -> Instant = Instant::now): CardsUi {
    val bundles = remember { mutableStateMapOf<String, Bundle>() }
    val refs = state.items.mapNotNull { it.bundleRef }.toSet()
    refs.forEach { ref ->
        LaunchedEffect(ref, state.helloCount) {
            val bundle = store.get(ref, state.helloCount)?.let(::parseBundle)
            if (bundle != null) bundles[ref] = bundle
        }
    }
    val offset = state.clockOffsetMs
    var now by remember { mutableStateOf(deviceNow()) }
    val running = state.cards.isNotEmpty()
    LaunchedEffect(running) {
        while (running) {
            now = deviceNow()
            delay(1000)
        }
    }
    return CardsUi(bundles, NOW_FORMAT.format(now.plusMillis(offset)))
}

/** 번들과 상태가 다 있을 때만 그린다 — 빈 말풍선을 만들지 않는다. */
@Composable
internal fun CardRow(item: ChatItem, state: ChatState, ui: CardsUi) {
    val ref = item.bundleRef ?: return
    val bundle = ui.bundles[ref] ?: return
    val snapshot = item.cardId?.let { state.cards[it] } ?: return
    val requestId = ((snapshot.state as? kotlinx.serialization.json.JsonObject)?.get("requestId") as? JsonPrimitive)?.content
    Column(Modifier.widthIn(max = PickleTheme.sizes.bubbleMaxWidth), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) {
    BundleView(
        bundle,
        snapshot.state.toValue(),
        ui.now,
        onAction = { action ->
            when (action) {
                is BundleAction.OpenArtifact -> ui.onOpenArtifact(action.artifactId, null)
                is BundleAction.AnswerPermission -> ui.onAnswerPermission(action.requestId, action.optionId)
            }
        },
        blocked = { it is BundleAction.AnswerPermission && it.requestId in state.answering },
    )
    if (requestId != null && requestId in state.answerFailed) {
        Text(stringResource(R.string.permission_answer_failed), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
    }
    }
}

/** 작업이 남긴 파일 말풍선(MD · 크기). 누르면 md 시트. */
@Composable
internal fun FileRow(item: ChatItem, onOpen: (String, String?) -> Unit) {
    val id = (item.body["artifactId"] as? JsonPrimitive)?.content ?: return
    val name = (item.body["name"] as? JsonPrimitive)?.content ?: return
    val mime = (item.body["mime"] as? JsonPrimitive)?.content ?: "text/markdown"
    val size = (item.body["size"] as? JsonPrimitive)?.content?.toLongOrNull() ?: 0L
    val kind = if (mime.startsWith("text/markdown") || name.endsWith(".md", ignoreCase = true)) stringResource(R.string.artifact_kind_md) else mime
    Row(
        Modifier
            .widthIn(max = PickleTheme.sizes.bubbleMaxWidth)
            .background(MaterialTheme.colorScheme.surface, PickleTheme.shapes.card)
            .clickable(role = Role.Button) { onOpen(id, name) }
            .padding(PickleTheme.spacing.cardPadding),
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        FileBadge(mime)
        Column(Modifier.weight(1f, fill = false)) {
            Text(name, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text("$kind · ${formatBytes(size)}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        // 누를 수 있는 줄은 오른쪽 chevron(디자인 시스템).
        Icon(
            painterResource(PickleIcons.ChevronRight),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/**
 * 권한 창은 화면을 덮는다. 카드가 막 생겼을 때 띄우면 첫 진행을 가리고(리뷰 S11), 끝난 뒤에 띄우면 완료 요약·파일 카드를 처음 보는 순간을
 * 가린다(리뷰 S12). 그래서 진행 중인 카드에 단계가 둘 이상 찍힌 때(사용자가 진행이 움직이는 것을 본 뒤) 묻는다.
 * 단계가 둘이 되기 전에 끝난 짧은 일은 끝난 뒤에 묻는다.
 */
internal fun cardShownProgress(cards: Map<String, kr.co.sandcorp.pickle.protocol.CardSnapshot>): Boolean = cards.values.any { c ->
    val o = c.state as? kotlinx.serialization.json.JsonObject
    val status = (o?.get("status") as? JsonPrimitive)?.content
    val steps = (o?.get("steps") as? kotlinx.serialization.json.JsonArray)?.size ?: 0
    (status == "running" && steps >= 2) || status == "succeeded" || status == "failed"
}

/** 이 화면에서 일을 맡긴 뒤에만 묻는다. 다시 로그인해 불러온 지난 카드는 「첫 일」이 아니다. */
internal fun shouldAskNotificationPermission(handedOff: Boolean, cards: Map<String, kr.co.sandcorp.pickle.protocol.CardSnapshot>): Boolean =
    handedOff && cardShownProgress(cards)

/** 첫 작업 카드가 진행을 보인 뒤 알림 권한을 한 번 묻는다(Android 13+). 거절해도 앱은 그대로 쓴다. */
@Composable
fun RequestNotificationPermissionOnFirstCard(hasCard: Boolean) {
    val launcher = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) {}
    val context = androidx.compose.ui.platform.LocalContext.current
    LaunchedEffect(hasCard) {
        if (hasCard && android.os.Build.VERSION.SDK_INT >= 33 &&
            androidx.core.content.ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED
        ) launcher.launch(android.Manifest.permission.POST_NOTIFICATIONS)
    }
}
