package app.pickleclone.ui

import androidx.compose.runtime.staticCompositionLocalOf

/** 화면 카드와 앱 안의 줄이 여는 곳(명세 16 §3). */
enum class AppScreen(val target: String) {
    Contact("contact"),
    Contacts("contacts"),
    ContactAdd("contact_add"),
    Sharing("sharing"),
    Account("account"),
    Pickle("pickle"),
    Invite("invite"),
    History("history"),
    Conversations("conversations"),
    Display("display"),
    Notifications("notifications"),
    Report("report"),
    Feedback("feedback"),
    Search("search"),
    Archive("archive"),
    Phone("phone"),
    Phonebook("phonebook"),
    Connections("connections"),
    Security("security"),
    Usage("usage"),
    /** 「이 말부터 지우기」 확인 창. 화면 카드의 `query` 가 그 말의 id 다. */
    Rewind("rewind"),
    ;

    companion object {
        fun of(target: String): AppScreen? = entries.firstOrNull { it.target == target }
    }
}

/** 서버가 준 「의견 보내기」 받는 주소. 없으면 그 줄과 단추를 두지 않는다. */
val LocalFeedbackEmail = staticCompositionLocalOf<String?> { null }
