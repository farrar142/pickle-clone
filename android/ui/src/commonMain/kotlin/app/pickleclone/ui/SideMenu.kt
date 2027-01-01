package app.pickleclone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ContactTalks
import app.pickleclone.ui.basics.ConversationsSection
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.menu_chat
import app.pickleclone.ui.resources.search_title
import app.pickleclone.ui.resources.tab_archive
import app.pickleclone.ui.resources.tab_contacts
import app.pickleclone.ui.resources.tab_explore
import app.pickleclone.ui.resources.tab_my
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

const val SIDE_MENU_TAG = "side-menu"
const val SIDE_MENU_SCRIM_TAG = "side-menu-scrim"

/**
 * 왼쪽 메뉴(명세 21 §16.4): 기본 채팅·연락처·둘러보기·보관함·나의 피클, 그 아래 추가 대화, 맨 아래 검색.
 * [talks]·[onSearch] 가 null 이면 서버에 없는 것이라 두지 않는다.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SideMenu(
    onTab: (AppTab) -> Unit,
    onContacts: () -> Unit,
    onSearch: (() -> Unit)?,
    talks: ContactTalks?,
    covered: Boolean,
    onErrand: ((String) -> Unit)?,
    onPhone: ((String) -> Unit)?,
    onDismiss: () -> Unit,
) {
    Box(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize().background(BottomSheetDefaults.ScrimColor).testTag(SIDE_MENU_SCRIM_TAG).clickable(onClickLabel = null, onClick = onDismiss))
        Column(
            Modifier
                .fillMaxHeight()
                .widthIn(max = PickleTheme.sizes.sideMenuWidth)
                .fillMaxWidth(WIDTH_SHARE)
                .background(MaterialTheme.colorScheme.background)
                // 아래의 화면이 눌리지 않게 먹는다.
                .pointerInput(Unit) { detectTapGestures { } }
                .windowInsetsPadding(WindowInsets.statusBars)
                .navigationBarsPadding()
                .testTag(SIDE_MENU_TAG),
        ) {
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                MenuRow(stringResource(Res.string.menu_chat), PickleIcons.Tab.Chat) { onTab(AppTab.Chat) }
                MenuRow(stringResource(Res.string.tab_contacts), PickleIcons.Tab.Contacts, onContacts)
                MenuRow(stringResource(Res.string.tab_explore), PickleIcons.Tab.Explore) { onTab(AppTab.Explore) }
                MenuRow(stringResource(Res.string.tab_archive), PickleIcons.Tab.Archive) { onTab(AppTab.Archive) }
                MenuRow(stringResource(Res.string.tab_my), PickleIcons.Tab.My) { onTab(AppTab.My) }
                if (talks != null) {
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    ConversationsSection(talks, covered, onErrand, onPhone)
                }
            }
            if (onSearch != null) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                ListRow(stringResource(Res.string.search_title), onClick = onSearch, leading = { Icon(painterResource(PickleIcons.Search), null) })
            }
        }
    }
}

private const val WIDTH_SHARE = 0.85f

@Composable
private fun MenuRow(label: String, icon: PickleIcons.Tab, onClick: () -> Unit) {
    ListRow(label, onClick = onClick, leading = { Icon(painterResource(icon.outlined), null) })
}
