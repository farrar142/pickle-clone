package app.pickleclone.ui.call

import androidx.compose.runtime.Composable

private val SMS_CODE = Regex("(?<![0-9])[0-9]{6}(?![0-9])")

/** 문자 글에서 6자리 인증 코드. */
fun smsCodeIn(message: String): String? = SMS_CODE.find(message)?.value

/**
 * [attempt] 마다 인증 문자를 기다린다. 안드로이드는 SMS User Consent 로 그 문자 한 통만 허락받아 읽는다(문자 읽기 권한 없음).
 * 아이폰은 입력 칸의 일회용 코드 힌트로 키보드가 채운다.
 */
@Composable
internal expect fun SmsCodeListener(attempt: Int, onCode: (String) -> Unit)
