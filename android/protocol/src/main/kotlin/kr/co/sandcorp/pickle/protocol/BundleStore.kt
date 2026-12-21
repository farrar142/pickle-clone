package kr.co.sandcorp.pickle.protocol

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * 번들 원본 캐시. 이름에 버전이 들어 있어(`task-card@1`) 한 번 받은 것은 그대로 쓰되,
 * 처음 쓸 때 한 번 ETag 로 확인한다. 못 받으면(오프라인) 가진 것을 쓰고, 없으면 null — 화면은 자리표시를 그린다.
 */
class BundleStore(private val api: PickleApi) {
    private class Entry(val text: String, val etag: String?, var checked: Boolean)

    private val entries = HashMap<String, Entry>()
    private val lock = Mutex()

    suspend fun get(ref: String): String? = lock.withLock {
        val cur = entries[ref]
        if (cur != null && cur.checked) return@withLock cur.text
        when (val r = api.bundle(ref, cur?.etag)) {
            is ApiResult.Ok -> when (val v = r.value) {
                is BundleFetch.Fresh -> { entries[ref] = Entry(v.text, v.etag, true); v.text }
                BundleFetch.NotModified -> { cur?.checked = true; cur?.text }
            }
            else -> cur?.text
        }
    }
}
