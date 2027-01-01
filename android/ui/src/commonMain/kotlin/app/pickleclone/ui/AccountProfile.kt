package app.pickleclone.ui

import androidx.compose.runtime.staticCompositionLocalOf
import app.pickleclone.protocol.AccountPatch

/** 계정·프로필 화면에 보이는 값(명세 16 §6). */
data class AccountValues(val name: String?, val birthDate: String?, val country: String?, val birthLocked: Boolean, val pickleName: String?, val speechStyle: String? = null)

sealed interface AccountSave {
    data object Saved : AccountSave

    /** `code` 는 서버의 오류 코드. 닿지 못했으면 null. */
    data class Failed(val code: String?, val minAge: Int?, val unknown: Boolean = false) : AccountSave
}

/** null 이면 값을 바꾸는 자리가 없다. `load` 는 못 받으면 null. */
class AccountProfileUi(val load: suspend () -> AccountValues?, val save: suspend (AccountPatch) -> AccountSave)

val LocalAccountProfile = staticCompositionLocalOf<AccountProfileUi?> { null }
