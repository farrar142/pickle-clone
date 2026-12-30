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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleDisc
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.widget_add
import app.pickleclone.ui.resources.widget_manual
import org.jetbrains.compose.resources.stringResource

/** 「나의 피클」 → 「홈 화면 위젯」. 미리보기와 고정 요청. */
@Composable
fun WidgetScreen(pickleName: String, pin: WidgetPin) {
    var manual by remember { mutableStateOf(false) }
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(PickleTheme.spacing.screenHorizontal),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        PickleDisc(PickleTheme.sizes.avatar * 2)
        Text(pickleName, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
        PickleButton(stringResource(Res.string.widget_add), { if (pin.supported) pin.request() else manual = true }, Modifier.fillMaxWidth())
        if (manual) Text(stringResource(Res.string.widget_manual), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
