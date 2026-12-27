package app.pickleclone.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import app.pickleclone.designsystem.EmptyView
import app.pickleclone.designsystem.ScreenHeader
import app.pickleclone.designsystem.TabHeader

@Composable
internal fun EmptyState(title: Int, text: Int) {
    Column(Modifier.fillMaxSize()) {
        TabTitle(title)
        EmptyView(stringResource(text), Modifier.weight(1f))
    }
}

@Composable
internal fun TabTitle(title: Int) {
    TabHeader(stringResource(title))
}

/** 뒤로 가기와 제목이 있는 하위 화면. */
@Composable
internal fun SubPage(title: String, onBack: () -> Unit, content: @Composable () -> Unit) {
    Column(Modifier.fillMaxSize()) {
        ScreenHeader(title, onBack = onBack)
        content()
    }
}
