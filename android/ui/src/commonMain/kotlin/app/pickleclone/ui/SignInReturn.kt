package app.pickleclone.ui

import androidx.compose.runtime.staticCompositionLocalOf

/** 다시 로그인한 뒤 돌아갈 화면. [chatCard] 는 화면 카드로 열었던 화면이면 그 카드다. */
class ReturnPlace(val page: String, val chatCard: String?)

/** 다시 로그인하는 동안 하던 화면과 적어 둔 번호를 메모리에만 두고, 같은 계정에만 한 번씩 돌려준다. */
class SignInReturn(private val userId: () -> String?) {
    private var owner: String? = null
    private var place: ReturnPlace? = null
    private var number = ""

    /** 지금 보는 화면을 연 화면 카드. */
    var openedFrom: String? = null

    /** 로그아웃하기 전에 부른다. */
    fun keep(page: String, number: String = "") {
        owner = userId()
        place = ReturnPlace(page, openedFrom)
        this.number = number
    }

    fun takePlace(): ReturnPlace? {
        if (owner != userId()) clear()
        return place.also { place = null }
    }

    fun takeNumber(): String {
        if (owner != userId()) clear()
        return number.also { number = "" }
    }

    fun clear() {
        owner = null
        place = null
        number = ""
        openedFrom = null
    }
}

val LocalSignInReturn = staticCompositionLocalOf<SignInReturn?> { null }
