package app.pickleclone.ui.call

import androidx.compose.runtime.Composable
import app.pickleclone.ui.elapsedMillis
import app.pickleclone.call.CallController
import app.pickleclone.call.PhoneCallController

/** 마이크 권한을 묻고 통화를 시작한다. 부르는 값은 피클 이름. 걸 수 없으면 null. */
@Composable
expect fun rememberStartCall(): ((String) -> Unit)?

/** 통화가 있으면 앱 위에 통화 화면이나 끝난 까닭을 띄운다. */
@Composable
expect fun CallHost(calls: CallController, now: () -> Long = { elapsedMillis() })

/** 연습 전화가 오면 앱 위에 받는 화면을 띄운다. 앞에 올 때와 다시 이어졌을 때([online]) 거는 중인 전화를 묻는다. */
@Composable
expect fun PhoneHost(phone: PhoneCallController, online: Int = 0, questions: List<PhoneQuestion> = emptyList())
