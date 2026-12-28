package app.pickleclone

import androidx.compose.runtime.Composable

/** Debug 가 아닌 구성에는 붙여 넣기 가짜가 없다. */
@Composable
internal fun TransferPasteHost(content: @Composable () -> Unit) = content()
