package app.pickleclone.ui.peer

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import app.pickleclone.protocol.DeviceContact
import app.pickleclone.protocol.PhonebookAccess
import app.pickleclone.protocol.PhonebookNumber
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val CONSENTED = "consented"
private const val SAW_ACCESS = "saw_access"
private const val SYNCED = "synced"

/** 안드로이드 주소록. 이름과 번호만 읽는다. */
class AndroidPhonebook(private val context: Context) : PhonebookPlatform {
    private val prefs by lazy { context.getSharedPreferences("pickle_phonebook", Context.MODE_PRIVATE) }

    override var consented: String?
        get() = prefs.getString(CONSENTED, null)
        set(value) = prefs.edit().putString(CONSENTED, value).apply()

    override var sawAccess: Boolean
        get() = prefs.getBoolean(SAW_ACCESS, false)
        set(value) = prefs.edit().putBoolean(SAW_ACCESS, value).apply()

    override var synced: String?
        get() = prefs.getString(SYNCED, null)
        set(value) = prefs.edit().putString(SYNCED, value).apply()

    override fun access() =
        if (context.checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED) PhonebookAccess.Granted else PhonebookAccess.None

    override fun region(): String? = Locale.getDefault().country.takeIf { it.length == 2 }

    override suspend fun read(): List<DeviceContact> = withContext(Dispatchers.IO) {
        val names = LinkedHashMap<String, String>()
        val numbers = HashMap<String, LinkedHashMap<String, PhonebookNumber>>()
        val columns = arrayOf(Phone.LOOKUP_KEY, Phone.DISPLAY_NAME_PRIMARY, Phone.NUMBER, Phone.TYPE)
        // null 은 읽지 못한 것이다. 빈 목록으로 올리면 서버의 것이 지워진다.
        val cursor = context.contentResolver.query(Phone.CONTENT_URI, columns, null, null, null) ?: error("주소록을 읽지 못했다")
        cursor.use {
            while (it.moveToNext()) {
                val id = it.getString(0) ?: continue
                val name = it.getString(1) ?: continue
                val number = it.getString(2) ?: continue
                names[id] = name
                numbers.getOrPut(id) { LinkedHashMap() }.getOrPut(number.filter { c -> c.isDigit() || c == '+' }) { PhonebookNumber(number, label(it.getInt(3))) }
            }
        }
        names.map { (id, name) -> DeviceContact(id, name, numbers.getValue(id).values.toList()) }
    }

    private fun label(type: Int) = when (type) {
        Phone.TYPE_WORK, Phone.TYPE_WORK_MOBILE -> "work"
        Phone.TYPE_HOME -> "home"
        else -> "mobile"
    }

    @Composable
    override fun rememberAsk(onAnswer: () -> Unit): () -> Unit {
        val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { onAnswer() }
        return { ask.launch(Manifest.permission.READ_CONTACTS) }
    }

    override fun openSettings() =
        context.startActivity(
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
}
