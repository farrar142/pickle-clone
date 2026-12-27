package app.pickleclone.ui

import androidx.compose.runtime.Composable

/** 앱 이름은 빌드 변형마다 달라 설치된 앱의 라벨을 읽는다. */
@Composable
expect fun appName(): String
