package app.pickleclone.ui

import android.provider.Settings
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext

/** 안드로이드의 「애니메이션 삭제」는 배율을 0 으로 둔다. */
@Composable
internal actual fun systemReducesMotion(): Boolean =
    Settings.Global.getFloat(LocalContext.current.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
