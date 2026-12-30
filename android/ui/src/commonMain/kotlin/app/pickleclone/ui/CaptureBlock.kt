package app.pickleclone.ui

import androidx.compose.runtime.Composable

/** 화면 캡처만 막는다: 비밀번호 관리자·자동 채우기는 써야 하는 로그인 화면(명세 09 §11). iOS 는 캡처를 막을 수 없다(명세 13). */
@Composable
expect fun CaptureBlock()

/** [CaptureBlock] 이 캡처까지 막는가. 아니면 앱 전환 화면만 가린다. */
internal expect val canBlockCapture: Boolean
