package app.pickleclone.ui

import androidx.compose.runtime.Composable

/** [content] 를 이미 열린 대화상자·시트까지 덮는 창에 그린다. */
@Composable
internal expect fun TopCover(content: @Composable () -> Unit)
