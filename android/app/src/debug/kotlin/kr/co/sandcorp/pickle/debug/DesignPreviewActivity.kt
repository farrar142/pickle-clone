package kr.co.sandcorp.pickle.debug

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.colorResource
import androidx.compose.ui.res.painterResource
import kr.co.sandcorp.pickle.R
import androidx.compose.ui.unit.Dp
import kr.co.sandcorp.pickle.designsystem.PickleIcons
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.TaskStage
import kr.co.sandcorp.pickle.interpreter.BundleView
import kr.co.sandcorp.pickle.interpreter.Value
import kr.co.sandcorp.pickle.interpreter.parseBundle
import kr.co.sandcorp.pickle.interpreter.Bundle as UiBundle

/** debug 빌드 전용 디자인 미리보기: 채팅 화면 한 장에 토큰·아이콘·번들 카드를 모은다. */
class DesignPreviewActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val taskCard = assets.open("bundles/task-card.bundle.json").bufferedReader().use { parseBundle(it.readText()) }
        setContent { PickleTheme { DesignPreview(taskCard) } }
    }
}

private const val NOW = "2026-12-21T04:00:58.000Z"
private val fileCard = parseBundle(
    """{"schema":1,"name":"file-card","version":1,"root":{"type":"FileCard","name":"{{ state.name }}","mime":"text/markdown","size":31744,
      "onTap":{"action":"openArtifact","artifactId":"a1"}}}""",
)

private fun state(vararg pairs: Pair<String, String>) = Value.Obj(pairs.associate { (k, v) -> k to Value.Str(v) })

private enum class Tab(val label: String, val icon: PickleIcons.Tab) {
    Chat("채팅", PickleIcons.Tab.Chat),
    Explore("둘러보기", PickleIcons.Tab.Explore),
    Contacts("연락처", PickleIcons.Tab.Contacts),
    Archive("보관함", PickleIcons.Tab.Archive),
    My("내 피클", PickleIcons.Tab.My),
}

@Composable
fun DesignPreview(taskCard: UiBundle?) {
    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
        Header()
        Column(
            Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = PickleTheme.spacing.screenHorizontal),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
        ) {
            Bubble("이번 주말 실내 데이트 코스 3개 조사해서 문서로 정리해 주세요.", mine = true)
            Bubble("네, 날씨와 운영 시간까지 확인해서 정리해 둘게요.", mine = false)
            taskCard?.let { card ->
                Agent {
                    BundleView(
                        card,
                        state("title" to "실내 데이트 코스 조사", "status" to "running", "currentLabel" to "「연남 전시」 검색", "startedAt" to "2026-12-21T04:00:00Z"),
                        NOW,
                        {},
                    )
                }
                Agent { BundleView(card, state("title" to "실내 데이트 코스 조사", "status" to "succeeded", "finishedAt" to "2026-12-21T04:00:40Z"), NOW, {}) }
            }
            fileCard?.let { Agent { BundleView(it, state("name" to "indoor-date-courses.md"), NOW, {}) } }
            Stages()
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.lg)) {
                AppIcon()
                Palette()
            }
        }
        InputBar()
        TabBar()
    }
}

@Composable
private fun Header() {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
    ) {
        IconImage(PickleIcons.Menu, MaterialTheme.colorScheme.onSurface)
        Box(
            Modifier.size(PickleTheme.sizes.avatar).background(MaterialTheme.colorScheme.primaryContainer, PickleTheme.shapes.pill),
            contentAlignment = Alignment.Center,
        ) { Text("콩", style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onPrimaryContainer) }
        Column(Modifier.weight(1f)) {
            Text("콩이", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
            Text("웹 둘러보는 중", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
        }
        Text("초대", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
    }
}

@Composable
private fun Agent(content: @Composable () -> Unit) {
    Box(Modifier.widthIn(max = PickleTheme.sizes.bubbleMaxWidth)) { content() }
}

@Composable
private fun Bubble(text: String, mine: Boolean) {
    Box(Modifier.fillMaxWidth(), contentAlignment = if (mine) Alignment.CenterEnd else Alignment.CenterStart) {
        Surface(
            Modifier.widthIn(max = PickleTheme.sizes.bubbleMaxWidth),
            shape = if (mine) PickleTheme.shapes.bubbleMine else PickleTheme.shapes.bubbleAgent,
            color = if (mine) PickleTheme.colors.bubbleMine else PickleTheme.colors.bubbleAgent,
            contentColor = if (mine) PickleTheme.colors.onBubbleMine else PickleTheme.colors.onBubbleAgent,
        ) {
            Text(text, Modifier.padding(horizontal = PickleTheme.spacing.lg, vertical = PickleTheme.spacing.md), style = MaterialTheme.typography.bodyLarge)
        }
    }
}

@Composable
private fun Stages() {
    Row(Modifier.padding(vertical = PickleTheme.spacing.sm), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.lg)) {
        listOf(TaskStage.Queued to "대기", TaskStage.Running to "진행", TaskStage.Succeeded to "완료", TaskStage.Failed to "실패").forEach { (stage, label) ->
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) {
                Icon(painterResource(stage.icon), null, Modifier.size(PickleTheme.sizes.iconSm), tint = stage.color)
                Text(label, style = MaterialTheme.typography.labelMedium, color = stage.color)
            }
        }
    }
}

@Composable
private fun Palette() {
    val c = MaterialTheme.colorScheme
    val s = PickleTheme.colors
    val swatches = listOf(c.primary, c.primaryContainer, c.secondary, c.secondaryContainer, c.tertiary, s.success, s.warning, s.info, c.error, c.surfaceContainerHigh, c.outline)
    Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) {
        swatches.chunked(6).forEach { line -> Row(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) { line.forEach { Box(Modifier.size(PickleTheme.sizes.icon).background(it, MaterialTheme.shapes.small)) } } }
    }
}

@Composable
private fun AppIcon() {
    Box(Modifier.size(PickleTheme.sizes.avatarLg).clip(MaterialTheme.shapes.extraLarge).background(colorResource(R.color.brand_launcher_background))) {
        Image(painterResource(R.drawable.ic_launcher_foreground), "앱 아이콘", Modifier.matchParentSize())
    }
}

@Composable
private fun InputBar() {
    Row(
        Modifier
            .padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm)
            .fillMaxWidth()
            .height(PickleTheme.sizes.inputBarHeight)
            .background(MaterialTheme.colorScheme.surfaceContainerHigh, PickleTheme.shapes.pill)
            .padding(start = PickleTheme.spacing.md, end = PickleTheme.spacing.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) {
        IconImage(PickleIcons.Add, MaterialTheme.colorScheme.onSurfaceVariant)
        Text("메시지 보내기", Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
        IconImage(PickleIcons.Mic, MaterialTheme.colorScheme.onSurfaceVariant)
        Box(
            Modifier.size(PickleTheme.sizes.touchTarget - PickleTheme.spacing.xs).background(MaterialTheme.colorScheme.primary, PickleTheme.shapes.pill),
            contentAlignment = Alignment.Center,
        ) { IconImage(PickleIcons.Send, MaterialTheme.colorScheme.onPrimary) }
    }
}

@Composable
private fun TabBar() {
    NavigationBar(containerColor = MaterialTheme.colorScheme.surface, tonalElevation = PickleTheme.elevation.flat) {
        Tab.entries.forEach { tab ->
            val selected = tab == Tab.Chat
            NavigationBarItem(
                selected = selected,
                onClick = {},
                icon = { Icon(painterResource(if (selected) tab.icon.filled else tab.icon.outlined), null, Modifier.size(PickleTheme.sizes.icon)) },
                label = { Text(tab.label, style = MaterialTheme.typography.labelSmall) },
                colors = NavigationBarItemDefaults.colors(
                    selectedIconColor = MaterialTheme.colorScheme.onPrimaryContainer,
                    selectedTextColor = MaterialTheme.colorScheme.onSurface,
                    indicatorColor = MaterialTheme.colorScheme.primaryContainer,
                    unselectedIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    unselectedTextColor = MaterialTheme.colorScheme.onSurfaceVariant,
                ),
            )
        }
    }
}

@Composable
private fun IconImage(res: Int, tint: androidx.compose.ui.graphics.Color, size: Dp = PickleTheme.sizes.icon) {
    Icon(painterResource(res), null, Modifier.size(size), tint = tint)
}
