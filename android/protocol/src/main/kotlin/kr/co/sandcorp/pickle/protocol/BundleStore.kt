package kr.co.sandcorp.pickle.protocol

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer

/**
 * 번들 원본 캐시. 처음 쓸 때, 그리고 연결이 새로 붙어 `hello` 를 받을 때마다(`epoch` 가 달라질 때) ETag 로 확인한다.
 * 서버가 새 판을 올리면 연결이 끊겼다 붙으므로, 앱을 다시 열지 않아도 바뀐 번들(같은 이름 안의 고침)을 받는다.
 * 받은 원본은 기기([SessionStore.bundleCache])에도 둔다. 카드는 번들이 있어야 그려지므로, 메모리에만 두면 앱을 끄고
 * 오프라인으로 처음 열 때 카드가 빠진다(#119). 못 받으면(오프라인) 가진 것을 쓰고, 없으면 null.
 */
class BundleStore(private val api: PickleApi, private val disk: SessionStore? = null) {
    private class Entry(val text: String, val etag: String?, var epoch: Int)

    @Serializable
    private data class Saved(val text: String, val etag: String? = null)

    private val entries = HashMap<String, Entry>()
    private val lock = Mutex()
    private val ser = MapSerializer(String.serializer(), Saved.serializer())

    suspend fun get(ref: String, epoch: Int = 0): String? = lock.withLock {
        val cur = entries[ref] ?: fromDisk(ref)
        if (cur != null && cur.epoch == epoch) return@withLock cur.text
        when (val r = api.bundle(ref, cur?.etag)) {
            is ApiResult.Ok -> when (val v = r.value) {
                is BundleFetch.Fresh -> { entries[ref] = Entry(v.text, v.etag, epoch); toDisk(); v.text }
                BundleFetch.NotModified -> { cur?.epoch = epoch; cur?.text }
            }
            else -> cur?.text
        }
    }

    /** 기기에 둔 원본은 아직 확인하지 않은 것으로(어느 epoch 와도 다르게) 올린다. */
    private fun fromDisk(ref: String): Entry? =
        load()[ref]?.let { Entry(it.text, it.etag, UNCHECKED) }?.also { entries[ref] = it }

    private fun load(): Map<String, Saved> =
        disk?.bundleCache()?.let { runCatching { WireJson.decodeFromString(ser, it) }.getOrNull() } ?: emptyMap()

    private fun toDisk() {
        val d = disk ?: return
        d.setBundleCache(WireJson.encodeToString(ser, load() + entries.mapValues { Saved(it.value.text, it.value.etag) }))
    }

    private companion object {
        const val UNCHECKED = Int.MIN_VALUE
    }
}
