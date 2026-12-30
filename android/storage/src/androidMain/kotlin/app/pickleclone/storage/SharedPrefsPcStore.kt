package app.pickleclone.storage

import android.content.Context
import android.content.SharedPreferences
import app.pickleclone.protocol.PcRecord
import app.pickleclone.protocol.PcStore
import org.json.JSONObject

/** 「PC id → 이름·PC 공개 열쇠·서명해 둔 상한」. 비밀값은 없다. */
class SharedPrefsPcStore(private val prefs: SharedPreferences) : PcStore {
    constructor(context: Context) : this(context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE))

    override fun get(id: String): PcRecord? = prefs.getString(id, null)?.let { text ->
        runCatching {
            val o = JSONObject(text)
            PcRecord(
                id, o.getString("name"), o.getString("pcPublicKey"), o.getString("phonePublicKey"), o.getString("userId"),
                o.getString("level"), o.getLong("serial"), o.getLong("issuedAt"), o.optString("declined").ifEmpty { null },
            )
        }.getOrNull()
    }

    override fun put(record: PcRecord) {
        val o = JSONObject()
            .put("name", record.name).put("pcPublicKey", record.pcPublicKey).put("phonePublicKey", record.phonePublicKey)
            .put("userId", record.userId).put("level", record.level).put("serial", record.serial).put("issuedAt", record.issuedAt)
            .putOpt("declined", record.declined)
        prefs.edit().putString(record.id, o.toString()).apply()
    }

    override fun remove(id: String) = prefs.edit().remove(id).apply()

    override fun clear() = prefs.edit().clear().apply()

    override fun isEmpty(): Boolean = prefs.all.isEmpty()

    private companion object {
        const val FILE = "pickle_pcs"
    }
}
