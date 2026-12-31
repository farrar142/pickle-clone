package app.pickleclone.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf

/** 한 카드에 넣던 값과 접기 상태. 비밀이 있으므로 메모리에만 둔다. */
internal class CardDraft(username: String) {
    var username by mutableStateOf(username)

    /** 비밀번호·인증번호·비밀 값. */
    var secret by mutableStateOf("")
    var allowPlain by mutableStateOf(false)

    /** 비밀 카드의 「특정 사이트에서만 사용」과 사이트 목록. */
    var sites: SitesState? = null
    var collapsed by mutableStateOf(false)
    var menu by mutableStateOf(false)
    var card by mutableStateOf<CardFieldsState?>(null)

    fun clear() {
        username = ""
        secret = ""
        card?.clear()
        sites = null
    }
}

/** `requestId` 별. 목록 밖에 두어 접거나 스크롤해도 남는다. */
internal class CardDrafts {
    private val drafts = mutableMapOf<String, CardDraft>()

    fun of(requestId: String, username: String): CardDraft = drafts.getOrPut(requestId) { CardDraft(username) }

    fun drop(requestId: String) {
        drafts.remove(requestId)?.clear()
    }
}

internal val LocalCardDrafts = staticCompositionLocalOf<CardDrafts?> { null }
