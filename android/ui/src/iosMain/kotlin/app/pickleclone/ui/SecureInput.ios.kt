package app.pickleclone.ui

import androidx.compose.runtime.Composable

// 아이폰에서 Compose 입력칸은 자동 채우기 대상이 아니라 가리기만 하면 된다.
@Composable
actual fun SecureScreen() = CaptureBlock()

// 자동 고침을 끈 입력칸은 iOS 키보드가 배우지 않는다.
@Composable
internal actual fun NoKeyboardLearning(content: @Composable () -> Unit) = content()
