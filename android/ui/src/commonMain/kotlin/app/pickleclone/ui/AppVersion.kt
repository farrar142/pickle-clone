package app.pickleclone.ui

import androidx.compose.runtime.staticCompositionLocalOf

data class AppVersion(val name: String, val build: String)

/** 마이 탭 아래에 보이는 앱 버전과 빌드 번호. */
val LocalAppVersion = staticCompositionLocalOf { AppVersion("", "") }
