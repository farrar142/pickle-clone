package app.pickleclone.ui.call

import androidx.compose.runtime.Composable
import app.pickleclone.call.CallController
import app.pickleclone.call.PhoneCallController

// 아이폰의 통화 화면 연결(마이크 권한, 통화 화면 띄우기)은 아직 없다. 앱은 [LocalCall] 을 비워 둔다.

@Composable
actual fun rememberStartCall(): ((String) -> Unit)? = null

@Composable
actual fun CallHost(calls: CallController, now: () -> Long) = Unit

@Composable
actual fun PhoneHost(phone: PhoneCallController, online: Int, questions: List<PhoneQuestion>) = Unit
