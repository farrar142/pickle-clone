package kr.co.sandcorp.pickle.ui.proactive

import androidx.compose.runtime.Composable
import kr.co.sandcorp.pickle.interpreter.BundleView

internal const val CALENDAR_ADD_CARD_READY = false

/** `calendar-add-card@1` (#474). */
@Composable
internal fun CalendarAddCard(card: ProactiveCard) {
    BundleView(card.bundle, card.state, card.now, onAction = {}, types = cardTypes(CALENDAR_ADD_CARD_READY))
}
