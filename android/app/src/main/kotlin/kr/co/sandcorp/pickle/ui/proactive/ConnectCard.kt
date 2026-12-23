package kr.co.sandcorp.pickle.ui.proactive

import androidx.compose.runtime.Composable
import kr.co.sandcorp.pickle.interpreter.BundleView

internal const val CONNECT_CARD_READY = false

/** `connect-card@1` (#470). */
@Composable
internal fun ConnectCard(card: ProactiveCard) {
    BundleView(card.bundle, card.state, card.now, onAction = {}, types = cardTypes(CONNECT_CARD_READY))
}
