package app.pickleclone.ui

import androidx.compose.runtime.Composable

/** 서버가 정화한 HTML 을 스크립트와 바깥 요청을 막은 화면으로 보여 준다(링크는 [onLink] 로). */
@Composable
internal expect fun IsolatedHtml(html: String, onLink: (String) -> Unit)

/** http(s) 링크만 브라우저로 연다. */
@Composable
expect fun rememberOpenLink(): (String) -> Unit
