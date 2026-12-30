package app.pickleclone.ui.widget

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleDisc
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.widget_add
import app.pickleclone.ui.resources.widget_manual
import org.jetbrains.compose.resources.stringResource

/** 「나의 피클」 → 「홈 화면 위젯」. 미리보기와 고정 요청 또는 추가 방법. */
@Composable
fun WidgetScreen(pickleName: String, pin: WidgetPin) {
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(PickleTheme.spacing.screenHorizontal),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        PickleDisc(PickleTheme.sizes.avatar * 2)
        Text(pickleName, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
        // 앱에서 고정할 수 없는 휴대폰(아이폰 등)은 추가 방법만 보인다.
        if (pin.supported) PickleButton(stringResource(Res.string.widget_add), pin::request, Modifier.fillMaxWidth())
        else Text(stringResource(Res.string.widget_manual), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
