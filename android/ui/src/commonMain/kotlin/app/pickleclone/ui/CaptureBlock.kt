package app.pickleclone.ui

import androidx.compose.runtime.Composable

/** 화면 캡처만 막는다: 비밀번호 관리자·자동 채우기는 써야 하는 로그인 화면(명세 09 §11). iOS 는 캡처를 막을 수 없다(명세 13). */
@Composable
expect fun CaptureBlock()

/** [on] 인 동안 앱 전환 화면에 내용이 보이지 않게 한다. 앱 잠금이 쓴다(명세 18 §6). */
@Composable
internal expect fun SwitcherGuard(on: Boolean)

/** [CaptureBlock] 이 캡처까지 막는가. 아니면 앱 전환 화면만 가린다. */
internal expect val canBlockCapture: Boolean
