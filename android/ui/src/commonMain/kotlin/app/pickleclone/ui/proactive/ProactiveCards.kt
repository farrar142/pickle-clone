package app.pickleclone.ui.proactive

import androidx.compose.runtime.Composable
import app.pickleclone.interpreter.Bundle
import app.pickleclone.interpreter.BundleView
import app.pickleclone.interpreter.KNOWN_TYPES
import app.pickleclone.interpreter.Value
import app.pickleclone.ui.BundleCardFrame
import app.pickleclone.ui.cardStatus
import app.pickleclone.ui.call.PhoneCallCard
import app.pickleclone.ui.call.PhoneQuestionCard
import app.pickleclone.ui.peer.PhoneNumbersCard
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.offer_failed
import app.pickleclone.vault.Vault

/** 여섯째 조각의 카드 하나. [armed] 가 거짓이면 막 나타난 카드라 누름을 버린다. */
class ProactiveCard(val bundle: Bundle, val state: Value, val now: String, val vault: Vault? = null, val armed: () -> Boolean)

/** 단추를 받을 준비가 안 된 카드는 옛 앱처럼 `PendingActions` 의 안내 글을 그린다. */
fun cardTypes(ready: Boolean): Set<String> = if (ready) KNOWN_TYPES else KNOWN_TYPES - "PendingActions"

/** 번들 이름으로 그 카드의 파일을 고른다. 다른 카드는 null. */
fun proactiveCardFor(bundleName: String): (@Composable (ProactiveCard) -> Unit)? = when (bundleName) {
    "connect-card" -> { card -> ConnectCard(card) }
    "profile-intro-card" -> { card -> ProfileIntroCard(card) }
    "mcp-add-card" -> { card ->
        val vault = card.vault
        // 금고가 없는 곳은 번들의 글을 보인다.
        if (vault != null) McpAddCard(card, vault) else BundleCardFrame(card.state.cardStatus()) { BundleView(card.bundle, card.state, card.now, onAction = {}, frame = it, types = KNOWN_TYPES) }
    }
    "calendar-add-card" -> { card -> CalendarAddCard(card) }
    "suggestion-card" -> { card -> CalendarAddCard(card, approveFailed = Res.string.offer_failed) }
    "mail-change-card" -> { card -> MailChangeCard(card) }
    "mail-send-card" -> { card -> MailSendCard(card) }
    "briefing-card" -> { card -> BriefingCard(card) }
    "offer-card" -> { card -> OfferCard(card) }
    "phone-call-card" -> { card -> PhoneCallCard(card) }
    "phone-question-card" -> { card -> PhoneQuestionCard(card) }
    "phone-numbers-card" -> { card -> PhoneNumbersCard(card) }
    else -> null
}
