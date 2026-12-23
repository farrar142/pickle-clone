package kr.co.sandcorp.pickle.ui.proactive

import androidx.compose.runtime.Composable
import kr.co.sandcorp.pickle.interpreter.BundleView

/** `briefing-card@1` (#485). */
@Composable
internal fun BriefingCard(card: ProactiveCard) {
    BundleView(card.bundle, card.state, card.now, onAction = {})
}
