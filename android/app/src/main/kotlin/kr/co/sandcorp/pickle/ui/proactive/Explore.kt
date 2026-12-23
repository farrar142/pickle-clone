package kr.co.sandcorp.pickle.ui.proactive

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.ui.TabTitle

internal const val EXPLORE_READY = false

/** 둘러보기 탭(#482). 「시작하기」를 보낸 뒤 [onOpenChat] 으로 채팅 탭에 간다. */
@Suppress("UNUSED_PARAMETER")
@Composable
internal fun ExploreTab(title: Int, onOpenChat: () -> Unit) {
    Column(Modifier.fillMaxSize()) {
        TabTitle(title)
        ProactiveEmpty(R.string.explore_empty, Modifier.weight(1f).fillMaxWidth())
    }
}
