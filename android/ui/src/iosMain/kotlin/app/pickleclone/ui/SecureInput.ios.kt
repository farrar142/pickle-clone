package app.pickleclone.ui

import androidx.compose.runtime.Composable

// 아이폰의 캡처 가리기는 #991 에서 채운다.
@Composable
actual fun SecureScreen() = Unit

// 자동 고침을 끈 입력칸은 iOS 키보드가 배우지 않는다.
@Composable
internal actual fun NoKeyboardLearning(content: @Composable () -> Unit) = content()
