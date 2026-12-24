package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import kr.co.sandcorp.pickle.designsystem.BottomDock
import kr.co.sandcorp.pickle.designsystem.PickleTheme

/** 머리 없는 전체 화면(시작·열쇠)의 틀. [dock] 은 아래에 고정되고 키보드가 떠도 그 위에 남는다. */
@Composable
internal fun IntroFrame(dock: (@Composable ColumnScope.() -> Unit)? = null, body: @Composable ColumnScope.() -> Unit) {
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding()) {
            body()
            if (dock != null) BottomDock(content = dock)
        }
    }
}

/** [IntroFrame] 의 본문이 스크롤되는 꼴. [center] 면 내용이 짧을 때 세로 가운데에 둔다. */
@Composable
internal fun IntroScreen(
    dock: (@Composable ColumnScope.() -> Unit)? = null,
    center: Boolean = true,
    align: Alignment.Horizontal = Alignment.Start,
    content: @Composable ColumnScope.() -> Unit,
) {
    IntroFrame(dock) {
        Column(
            Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())
                .padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.lg),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.lg, if (center) Alignment.CenterVertically else Alignment.Top),
            horizontalAlignment = align,
            content = content,
        )
    }
}
