package app.pickleclone.ui.peer

import androidx.compose.runtime.Composable
import app.pickleclone.protocol.DeviceContact
import app.pickleclone.protocol.PhonebookAccess
import app.pickleclone.protocol.PhonebookNumber
import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.ObjCObjectVar
import kotlinx.cinterop.alloc
import kotlinx.cinterop.memScoped
import kotlinx.cinterop.ptr
import kotlinx.cinterop.value
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.withContext
import platform.Contacts.CNAuthorizationStatusAuthorized
import platform.Contacts.CNContact
import platform.Contacts.CNContactFetchRequest
import platform.Contacts.CNContactFormatter
import platform.Contacts.CNContactFormatterStyle
import platform.Contacts.CNContactOrganizationNameKey
import platform.Contacts.CNContactPhoneNumbersKey
import platform.Contacts.CNContactStore
import platform.Contacts.CNEntityType
import platform.Contacts.CNLabelHome
import platform.Contacts.CNLabelWork
import platform.Contacts.CNLabeledValue
import platform.Contacts.CNPhoneNumber
import platform.Foundation.NSError
import platform.Foundation.NSLocale
import platform.Foundation.NSURL
import platform.Foundation.NSUserDefaults
import platform.Foundation.countryCode
import platform.Foundation.currentLocale
import platform.UIKit.UIApplication
import platform.UIKit.UIApplicationOpenSettingsURLString
import platform.darwin.dispatch_async
import platform.darwin.dispatch_get_main_queue

private const val CONSENTED = "pickle.phonebook.consented"
private const val SAW_ACCESS = "pickle.phonebook.sawAccess"
private const val SYNCED = "pickle.phonebook.synced"

/** `CNAuthorizationStatusLimited`(iOS 18). 그 전 SDK 에도 빌드되게 값으로 둔다. */
private const val LIMITED = 4L

/** 아이폰 주소록. 이름과 번호만 읽는다. `NSContactsUsageDescription` 이 있는 앱에서 쓴다. */
class IosPhonebook : PhonebookPlatform {
    private val defaults get() = NSUserDefaults.standardUserDefaults

    override var consented: String?
        get() = defaults.stringForKey(CONSENTED)
        set(value) = if (value == null) defaults.removeObjectForKey(CONSENTED) else defaults.setObject(value, forKey = CONSENTED)

    override var sawAccess: Boolean
        get() = defaults.boolForKey(SAW_ACCESS)
        set(value) = defaults.setBool(value, forKey = SAW_ACCESS)

    override var synced: String?
        get() = defaults.stringForKey(SYNCED)
        set(value) = if (value == null) defaults.removeObjectForKey(SYNCED) else defaults.setObject(value, forKey = SYNCED)

    override fun access(): PhonebookAccess {
        val status = CNContactStore.authorizationStatusForEntityType(CNEntityType.CNEntityTypeContacts)
        return when {
            status == CNAuthorizationStatusAuthorized -> PhonebookAccess.Granted
            status == LIMITED -> PhonebookAccess.Limited
            else -> PhonebookAccess.None
        }
    }

    override fun region(): String? = NSLocale.currentLocale.countryCode

    @OptIn(ExperimentalForeignApi::class, BetaInteropApi::class)
    override suspend fun read(): List<DeviceContact> = withContext(Dispatchers.IO) {
        val keys = listOf(
            CNContactFormatter.descriptorForRequiredKeysForStyle(CNContactFormatterStyle.CNContactFormatterStyleFullName),
            CNContactOrganizationNameKey,
            CNContactPhoneNumbersKey,
        )
        val people = mutableListOf<DeviceContact>()
        memScoped {
            val error = alloc<ObjCObjectVar<NSError?>>()
            val read = CNContactStore().enumerateContactsWithFetchRequest(CNContactFetchRequest(keysToFetch = keys), error.ptr) { contact, _ ->
                if (contact != null) people += person(contact)
            }
            // 읽지 못했는데 빈 목록으로 올리면 서버의 것이 지워진다.
            if (!read) error("주소록을 읽지 못했다")
        }
        people
    }

    private fun person(contact: CNContact) = DeviceContact(
        contact.identifier,
        CNContactFormatter.stringFromContact(contact, CNContactFormatterStyle.CNContactFormatterStyleFullName) ?: contact.organizationName,
        contact.phoneNumbers.mapNotNull { item ->
            val labeled = item as? CNLabeledValue ?: return@mapNotNull null
            val number = (labeled.value as? CNPhoneNumber)?.stringValue ?: return@mapNotNull null
            PhonebookNumber(
                number,
                when (labeled.label) {
                    CNLabelWork -> "work"
                    CNLabelHome -> "home"
                    else -> "mobile"
                },
            )
        },
    )

    @Composable
    override fun rememberAsk(onAnswer: () -> Unit): () -> Unit = {
        CNContactStore().requestAccessForEntityType(CNEntityType.CNEntityTypeContacts) { _, _ ->
            dispatch_async(dispatch_get_main_queue()) { onAnswer() }
        }
    }

    override fun openSettings() {
        val url = NSURL.URLWithString(UIApplicationOpenSettingsURLString) ?: return
        UIApplication.sharedApplication.openURL(url, emptyMap<Any?, Any>(), null)
    }
}
