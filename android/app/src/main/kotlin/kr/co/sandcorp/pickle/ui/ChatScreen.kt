package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleIcons
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.protocol.ChatItem
import kr.co.sandcorp.pickle.protocol.ChatState
import kr.co.sandcorp.pickle.protocol.ConnectionState

private enum class MainTab(val icon: PickleIcons.Tab, val label: Int) {
    Chat(PickleIcons.Tab.Chat, R.string.tab_chat),
    Explore(PickleIcons.Tab.Explore, R.string.tab_explore),
    Contacts(PickleIcons.Tab.Contacts, R.string.tab_contacts),
    Archive(PickleIcons.Tab.Archive, R.string.tab_archive),
    My(PickleIcons.Tab.My, R.string.tab_my),
}

/** 채팅 탭과 아래 5개 탭 막대. 기능이 있는 건 채팅·보관함뿐이고 나머지는 빈 화면이다. */
@Composable
fun ChatHomeScreen(
    pickleName: String?,
    state: ChatState,
    onSend: (String) -> Unit,
    onChoose: (messageId: String, choiceId: String) -> Unit,
    onSignOut: () -> Unit,
) {
    var tab by rememberSaveable { mutableStateOf(MainTab.Chat) }
    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
        Box(Modifier.weight(1f)) {
            when (tab) {
                MainTab.Chat -> ChatTab(pickleName, state, onSend, onChoose)
                MainTab.Archive -> ArchiveTab()
                MainTab.Explore -> EmptyState(R.string.empty_explore)
                MainTab.Contacts -> EmptyState(R.string.empty_contacts)
                MainTab.My -> MyTab(onSignOut)
            }
        }
        TabBar(tab) { tab = it }
    }
}

@Composable
private fun TabBar(selected: MainTab, onSelect: (MainTab) -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .navigationBarsPadding()
            .height(PickleTheme.sizes.tabBarHeight),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        for (t in MainTab.entries) {
            val on = t == selected
            val label = stringResource(t.label)
            Column(
                Modifier
                    .weight(1f)
                    .heightIn(min = PickleTheme.sizes.touchTarget)
                    .clickable(role = Role.Tab) { onSelect(t) },
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Image(
                    painterResource(if (on) t.icon.filled else t.icon.outlined),
                    contentDescription = null,
                    modifier = Modifier.size(PickleTheme.sizes.icon),
                )
                Text(
                    label,
                    style = MaterialTheme.typography.labelSmall,
                    color = if (on) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun EmptyState(text: Int) {
    Box(Modifier.fillMaxSize(), Alignment.Center) {
        Text(stringResource(text), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    }
}

@Composable
private fun MyTab(onSignOut: () -> Unit) {
    Column(Modifier.fillMaxSize(), Arrangement.Center, Alignment.CenterHorizontally) {
        Text(stringResource(R.string.empty_my), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        TextButton(onClick = onSignOut) { Text(stringResource(R.string.sign_out)) }
    }
}

@Composable
private fun ArchiveTab() {
    var sub by rememberSaveable { mutableStateOf(0) }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xxl)) {
            listOf(R.string.archive_artifacts, R.string.archive_media).forEachIndexed { i, label ->
                Text(
                    stringResource(label),
                    modifier = Modifier
                        .heightIn(min = PickleTheme.sizes.touchTarget)
                        .clickable(role = Role.Tab) { sub = i }
                        .padding(vertical = PickleTheme.spacing.md),
                    style = MaterialTheme.typography.titleSmall,
                    color = if (sub == i) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Box(Modifier.weight(1f)) { EmptyState(if (sub == 0) R.string.archive_empty_artifacts else R.string.archive_empty_media) }
    }
}

@Composable
private fun ChatTab(pickleName: String?, state: ChatState, onSend: (String) -> Unit, onChoose: (String, String) -> Unit) {
    Column(Modifier.fillMaxSize()) {
        ChatHeader(pickleName, state)
        val listState = rememberLazyListState()
        LaunchedEffect(state.items.size) {
            if (state.items.isNotEmpty()) listState.animateScrollToItem(state.items.lastIndex)
        }
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(),
            state = listState,
            contentPadding = androidx.compose.foundation.layout.PaddingValues(PickleTheme.spacing.screenHorizontal),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
        ) {
            items(state.items, key = { it.key }) { item -> MessageRow(item, onChoose) }
        }
        InputBar(onSend)
    }
}

@Composable
private fun ChatHeader(pickleName: String?, state: ChatState) {
    // 상태 줄: 서버가 알려 준 것이 우선이고, 끊겼으면 연결 중임을 알린다.
    val line = state.status ?: if (state.connection == ConnectionState.Online || !state.loaded) null else stringResource(R.string.chat_offline)
    Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md)) {
        Text(pickleName ?: stringResource(R.string.app_name), style = MaterialTheme.typography.titleMedium)
        if (line != null) Text(line, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun MessageRow(item: ChatItem, onChoose: (String, String) -> Unit) {
    val mine = item.role == "user"
    Row(Modifier.fillMaxWidth(), horizontalArrangement = if (mine) Arrangement.End else Arrangement.Start) {
        val choice = item.choice
        if (choice != null) {
            ChoiceCardView(choice, onPick = { id -> item.messageId?.let { onChoose(it, id) } })
        } else {
            val bg = if (mine) PickleTheme.colors.bubbleMine else PickleTheme.colors.bubbleAgent
            val fg = if (mine) PickleTheme.colors.onBubbleMine else PickleTheme.colors.onBubbleAgent
            Text(
                item.text.orEmpty(),
                modifier = Modifier
                    .widthIn(max = PickleTheme.sizes.bubbleMaxWidth)
                    .background(bg, if (mine) PickleTheme.shapes.bubbleMine else PickleTheme.shapes.bubbleAgent)
                    .padding(horizontal = PickleTheme.spacing.lg, vertical = PickleTheme.spacing.md),
                style = MaterialTheme.typography.bodyMedium,
                color = fg,
            )
        }
    }
}

@Composable
private fun ChoiceCardView(choice: kr.co.sandcorp.pickle.protocol.ChoiceCard, onPick: (String) -> Unit) {
    Column(
        Modifier
            .widthIn(max = PickleTheme.sizes.bubbleMaxWidth)
            .background(MaterialTheme.colorScheme.surfaceVariant, PickleTheme.shapes.card)
            .padding(PickleTheme.spacing.cardPadding),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) {
        Text(choice.text, style = MaterialTheme.typography.bodyMedium)
        for (o in choice.options) {
            val picked = choice.selected == o.id
            val answered = choice.selected != null
            Column(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = PickleTheme.sizes.touchTarget)
                    .border(
                        PickleTheme.sizes.divider,
                        if (picked) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                        PickleTheme.shapes.card,
                    )
                    .clickable(enabled = !answered, role = Role.Button) { onPick(o.id) }
                    .padding(PickleTheme.spacing.md),
            ) {
                Text(o.title, style = MaterialTheme.typography.titleSmall, color = if (picked) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface)
                if (o.description.isNotEmpty()) Text(o.description, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun InputBar(onSend: (String) -> Unit) {
    var text by rememberSaveable { mutableStateOf("") }
    val hint = stringResource(R.string.chat_input_hint)
    val sendLabel = stringResource(R.string.chat_send)
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) {
        Box(
            Modifier
                .weight(1f)
                .heightIn(min = PickleTheme.sizes.inputBarHeight)
                .background(MaterialTheme.colorScheme.surfaceVariant, PickleTheme.shapes.pill)
                .padding(horizontal = PickleTheme.spacing.lg),
            contentAlignment = Alignment.CenterStart,
        ) {
            if (text.isEmpty()) Text(hint, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            BasicTextField(
                value = text,
                onValueChange = { text = it },
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = hint },
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                maxLines = 4,
            )
        }
        Box(
            Modifier
                .size(PickleTheme.sizes.touchTarget)
                .background(MaterialTheme.colorScheme.primary, PickleTheme.shapes.pill)
                .clickable(enabled = text.isNotBlank(), role = Role.Button) {
                    onSend(text)
                    text = ""
                }
                .semantics { contentDescription = sendLabel },
            contentAlignment = Alignment.Center,
        ) {
            Image(painterResource(PickleIcons.Send), contentDescription = null, modifier = Modifier.size(PickleTheme.sizes.icon))
        }
    }
}

@Composable
fun ChatScreen(pickleName: String?, chat: kr.co.sandcorp.pickle.protocol.ChatEngine, onSignOut: () -> Unit) {
    val state by chat.state.collectAsState()
    ChatHomeScreen(pickleName, state, onSend = chat::send, onChoose = chat::choose, onSignOut = onSignOut)
}
