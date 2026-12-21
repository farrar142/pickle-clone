package kr.co.sandcorp.pickle.protocol

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * 번들 원본 캐시. 처음 쓸 때, 그리고 연결이 새로 붙어 `hello` 를 받을 때마다(`epoch` 가 달라질 때) ETag 로 확인한다.
 * 서버가 새 판을 올리면 연결이 끊겼다 붙으므로, 앱을 다시 열지 않아도 바뀐 번들(같은 이름 안의 고침)을 받는다.
 * 못 받으면(오프라인) 가진 것을 쓰고, 없으면 null — 화면은 자리표시를 그린다.
 */
class BundleStore(private val api: PickleApi) {
    private class Entry(val text: String, val etag: String?, var epoch: Int)

    private val entries = HashMap<String, Entry>()
    private val lock = Mutex()

    suspend fun get(ref: String, epoch: Int = 0): String? = lock.withLock {
        val cur = entries[ref]
        if (cur != null && cur.epoch == epoch) return@withLock cur.text
        when (val r = api.bundle(ref, cur?.etag)) {
            is ApiResult.Ok -> when (val v = r.value) {
                is BundleFetch.Fresh -> { entries[ref] = Entry(v.text, v.etag, epoch); v.text }
                BundleFetch.NotModified -> { cur?.epoch = epoch; cur?.text }
            }
            else -> cur?.text
        }
    }
}
