package app.pickleclone.ui

import androidx.compose.ui.Modifier

/** 휴대폰의 지역(ISO 3166-1 두 글자). 모르면 null. */
internal expect fun deviceRegion(): String?

/** ISO 3166-1 의 나라 코드 전부. */
internal expect fun regionCodes(): List<String>

/** 나라의 한국어 이름. 모르면 코드 그대로. */
internal expect fun regionName(code: String): String

/** 켜진 뒤로 흐른 시간(밀리초). 잠든 시간도 센다. */
internal expect fun elapsedMillis(): Long

/** 문제 신고에 함께 보내는 OS 이름과 판. */
internal expect fun osName(): String

/** 양옆 [edge] 픽셀까지 시스템의 뒤로 밀기를 받지 않는다. */
internal expect fun Modifier.excludeSideGestures(edge: Float): Modifier

/** 화면 언어의 이름 순서. */
internal expect fun nameOrder(): Comparator<String>
