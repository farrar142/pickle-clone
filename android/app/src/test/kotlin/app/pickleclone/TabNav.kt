package app.pickleclone

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isSelectable
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import app.pickleclone.ui.SIDE_MENU_SCRIM_TAG
import app.pickleclone.ui.SIDE_MENU_TAG

private val CONTACTS = setOf("연락처", "Contacts", "連絡先")

private fun any(vararg descriptions: String): SemanticsMatcher = descriptions.map { hasContentDescription(it) }.reduce { a, b -> a or b }

/** 아래 탭은 그림만 있어 이름(contentDescription)으로 누른다. 연락처는 왼쪽 메뉴에서 연다. */
fun ComposeTestRule.tab(name: String) {
    if (onAllNodes(hasTestTag(SIDE_MENU_TAG)).fetchSemanticsNodes().isNotEmpty()) {
        // 메뉴 위에 연락처가 덮여 있으면 먼저 닫는다.
        val back = onAllNodes(any("뒤로", "Back", "戻る"))
        if (back.fetchSemanticsNodes().isNotEmpty()) back.onLast().performSemanticsAction(SemanticsActions.OnClick)
        waitForIdle()
        onNode(hasTestTag(SIDE_MENU_SCRIM_TAG)).performSemanticsAction(SemanticsActions.OnClick)
        waitForIdle()
    }
    if (name in CONTACTS) {
        onNode(any("메뉴", "Menu", "メニュー")).performClick()
        onNode(hasText(name) and hasAnyAncestor(hasTestTag(SIDE_MENU_TAG))).performClick()
    } else {
        onNode(hasContentDescription(name) and isSelectable()).performClick()
    }
}
