package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext

/** 앱 이름은 빌드 변형마다 달라 설치된 앱의 라벨을 읽는다. */
@Composable
internal fun appName(): String {
    val context = LocalContext.current
    return context.applicationInfo.loadLabel(context.packageManager).toString()
}
