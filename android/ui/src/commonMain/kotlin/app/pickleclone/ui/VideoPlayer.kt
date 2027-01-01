package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

/** 받아 둔 동영상 파일을 재생 단추와 함께 [speed] 배속으로 튼다. 틀 수 없으면 [onError]. */
@Composable
internal expect fun VideoPlayer(path: String, speed: Float, onError: () -> Unit, modifier: Modifier)
