package app.pickleclone.ui.peer

import androidx.compose.runtime.staticCompositionLocalOf
import app.pickleclone.protocol.OtherBuild
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.emptyFlow
import app.pickleclone.protocol.ContactsService
import org.jetbrains.compose.resources.StringResource

/** 스캐너를 못 쓴다. [reason] 은 보일 문구의 리소스 id. */
class QrScanBlocked(val reason: StringResource, cause: Throwable? = null) : Exception(cause)

/** QR 하나를 읽는다. 그만두면 null, 찍을 수 없으면 예외([QrScanBlocked] 면 까닭을 안다)다. */
fun interface QrScanner {
    suspend fun scan(): String?
}

/** 연락처 화면들이 쓰는 것(명세 05 §10). */
class ContactsUi(
    val service: ContactsService,
    val serverBaseUrl: String,
    /** 다시 조회할 때. */
    val changes: Flow<Any> = emptyFlow(),
    /** 링크로 받은 피클 ID. 「추가 확인」을 띄우고 [onContactLinkShown] 을 부른다. */
    val pendingContact: StateFlow<String?> = MutableStateFlow(null),
    val onContactLinkShown: () -> Unit = {},
    val scanner: QrScanner = QrScanner { null },
    /** 번호 연락처. null 이면 그 화면이 없다. */
    val phonebook: PhonebookUi? = null,
    /** QR 로 읽은 링크가 다른 빌드의 것인지 가린다. */
    val otherBuild: OtherBuild? = null,
) {
    fun withScanner(scanner: QrScanner) = ContactsUi(service, serverBaseUrl, changes, pendingContact, onContactLinkShown, scanner, phonebook, otherBuild)
}

val LocalContacts = staticCompositionLocalOf<ContactsUi?> { null }
