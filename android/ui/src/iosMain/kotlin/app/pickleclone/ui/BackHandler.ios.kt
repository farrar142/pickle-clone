package app.pickleclone.ui

import androidx.compose.runtime.Composable
import app.pickleclone.designsystem.SystemBack

@Composable
// 화면의 뒤로 가기는 키보드가 떠 있어도 아이폰처럼 바로 돌아간다. 겹쳐 띄운 창만 키보드를 먼저 닫는다.
actual fun BackHandler(enabled: Boolean, onBack: () -> Unit) = SystemBack(enabled, keyboard = false, onBack = onBack)
