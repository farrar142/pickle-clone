package app.pickleclone.storage

import android.content.Context
import android.content.SharedPreferences
import app.pickleclone.protocol.MessageAttachment
import app.pickleclone.protocol.OutboxEntry
import app.pickleclone.protocol.OutboxStore
import app.pickleclone.protocol.ReplyQuote
import org.json.JSONArray
import org.json.JSONObject

/**
 * 못 보낸 말을 [SecretBox] 로 봉인해 앱 전용 SharedPreferences 에 둔다(대화 내용이라 세션과 같이 평문으로 두지 않는다).
 * 열 수 없는 값(키가 없어졌거나 깨짐)은 버린다.
 */
class SharedPrefsOutboxStore(
    private val prefs: SharedPreferences,
    private val box: SecretBox,
) : OutboxStore {
    constructor(context: Context, box: SecretBox = keystoreBox()) :
        this(context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE), box)

    override fun load(): List<OutboxEntry> {
        val sealed = prefs.getString(KEY, null) ?: return emptyList()
        return try {
            val arr = JSONArray(box.open(sealed) ?: return clearAndEmpty())
            List(arr.length()) { i -> arr.getJSONObject(i).let { OutboxEntry(it.getString("clientId"), it.getString("text"), it.optString("requestId").ifEmpty { null }, readAttachments(it), readReply(it)) } }
        } catch (_: Exception) {
            clearAndEmpty()
        }
    }

    override fun save(entries: List<OutboxEntry>) {
        if (entries.isEmpty()) {
            prefs.edit().remove(KEY).apply()
            return
        }
        val arr = JSONArray().apply { entries.forEach { put(JSONObject().put("clientId", it.clientId).put("text", it.text).putOpt("requestId", it.requestId).putOpt("attachments", writeAttachments(it.attachments)).putOpt("replyTo", it.replyTo?.let { r -> JSONObject().put("messageId", r.messageId).put("text", r.text).putOpt("seq", r.seq) })) } }
        prefs.edit().putString(KEY, box.seal(arr.toString())).apply()
    }

    private fun readReply(entry: JSONObject): ReplyQuote? = entry.optJSONObject("replyTo")?.let {
        ReplyQuote(it.getString("messageId"), if (it.has("seq")) it.getLong("seq") else null, it.getString("text"))
    }

    private fun readAttachments(entry: JSONObject): List<MessageAttachment> {
        val arr = entry.optJSONArray("attachments") ?: return emptyList()
        return List(arr.length()) { i -> arr.getJSONObject(i).let { MessageAttachment(it.getString("artifactId"), it.getString("name"), it.getString("mime"), it.getLong("size")) } }
    }

    private fun writeAttachments(list: List<MessageAttachment>): JSONArray? = if (list.isEmpty()) null else JSONArray().apply {
        list.forEach { put(JSONObject().put("artifactId", it.artifactId).put("name", it.name).put("mime", it.mime).put("size", it.size)) }
    }

    private fun clearAndEmpty(): List<OutboxEntry> {
        prefs.edit().remove(KEY).apply()
        return emptyList()
    }

    companion object {
        const val FILE = "pickle_outbox"
        private const val KEY = "entries"
    }
}
