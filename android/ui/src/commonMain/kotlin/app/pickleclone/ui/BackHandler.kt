package app.pickleclone.ui

import androidx.compose.runtime.Composable

/** 시스템 뒤로 가기. iOS 에는 뒤로 키가 없어 화면의 뒤로 단추만 쓴다. */
@Composable
expect fun BackHandler(enabled: Boolean = true, onBack: () -> Unit)
