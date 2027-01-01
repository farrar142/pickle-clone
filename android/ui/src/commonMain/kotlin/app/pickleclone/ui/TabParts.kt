package app.pickleclone.ui

import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import org.jetbrains.compose.resources.stringResource
import app.pickleclone.designsystem.EmptyView
import app.pickleclone.designsystem.ScreenHeader
import app.pickleclone.designsystem.TabHeader
import org.jetbrains.compose.resources.StringResource

@Composable
fun EmptyState(title: StringResource, text: StringResource) {
    Column(Modifier.fillMaxSize()) {
        TabTitle(title)
        EmptyView(stringResource(text), Modifier.weight(1f))
    }
}

@Composable
fun TabTitle(title: StringResource) {
    TabHeader(stringResource(title))
}

/** 뒤로 가기와 제목이 있는 하위 화면. */
@Composable
fun SubPage(title: String, onBack: () -> Unit, actions: @Composable RowScope.() -> Unit = {}, content: @Composable () -> Unit) {
    Column(Modifier.fillMaxSize()) {
        ScreenHeader(title, onBack = onBack, actions = actions)
        content()
    }
}
