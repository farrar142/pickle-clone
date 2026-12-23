package kr.co.sandcorp.pickle.ui.proactive

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.vault.Vault

internal const val CONNECTIONS_READY = false

/** 「연결된 앱 및 서비스」의 `editing` 값이 이것으로 시작하면 연결의 하위 화면이다. */
internal const val CONNECT_PAGE = "connect:"

/** 「연결된 앱 및 서비스」 위쪽의 「연결」(#470). [onOpen] 에 [CONNECT_PAGE] 로 시작하는 값을 주면 [ConnectPage] 가 열린다. */
@Suppress("UNUSED_PARAMETER")
@Composable
internal fun ConnectSection(vault: Vault, onOpen: (String?) -> Unit) {
    ProactiveEmpty(R.string.connections_empty, Modifier.fillMaxWidth())
}

@Suppress("UNUSED_PARAMETER")
@Composable
internal fun ConnectPage(vault: Vault, page: String, onOpen: (String?) -> Unit) = Unit
