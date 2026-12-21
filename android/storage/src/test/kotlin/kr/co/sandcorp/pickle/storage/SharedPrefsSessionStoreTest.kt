package kr.co.sandcorp.pickle.storage

import android.content.Context
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import kr.co.sandcorp.pickle.protocol.StoredSession
import javax.crypto.KeyGenerator

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class SharedPrefsSessionStoreTest {
    private val ctx: Context = RuntimeEnvironment.getApplication()
    private fun newBox() = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey().let { k -> AesGcmBox { k } }
    private val prefs get() = ctx.getSharedPreferences(SharedPrefsSessionStore.FILE, Context.MODE_PRIVATE)

    @Test
    fun 저장한_세션을_읽고_파일에는_평문이_없다() {
        val store = SharedPrefsSessionStore(prefs, newBox())
        store.save(StoredSession("access-AAA", "refresh-BBB", "user-CCC"))
        store.setPendingVerifier("verifier-DDD")
        val device = store.deviceId()
        assertEquals(StoredSession("access-AAA", "refresh-BBB", "user-CCC"), store.load())
        assertEquals("verifier-DDD", store.pendingVerifier())
        assertEquals(device, store.deviceId())
        val file = prefs.all.values.joinToString()
        for (secret in listOf("access-AAA", "refresh-BBB", "user-CCC", "verifier-DDD", device)) assertFalse(secret, file.contains(secret))
    }

    @Test
    fun 채팅에_들어온_계정과_보관함_목록은_봉인해_두고_로그아웃하면_지운다() {
        val store = SharedPrefsSessionStore(prefs, newBox())
        store.save(StoredSession("a", "r", "u"))
        store.setReadyPickleName("Pico-EEE")
        store.setArchiveCache("[{\"name\":\"문서-FFF.md\"}]")
        assertEquals("Pico-EEE", store.readyPickleName())
        assertEquals("[{\"name\":\"문서-FFF.md\"}]", store.archiveCache())
        val file = prefs.all.values.joinToString()
        assertFalse(file.contains("Pico-EEE"))
        assertFalse(file.contains("문서-FFF"))
        store.clear()
        assertNull(store.readyPickleName())
        assertNull(store.archiveCache())
    }

    @Test
    fun 키가_다른_기기로_옮겨져_열_수_없으면_로그아웃_상태로_시작하고_기기_id_도_새로() {
        val old = SharedPrefsSessionStore(prefs, newBox())
        old.save(StoredSession("a", "r", "u"))
        val oldDevice = old.deviceId()
        val moved = SharedPrefsSessionStore(prefs, newBox()) // 다른 키
        assertNull(moved.load())
        assertNotEquals(oldDevice, moved.deviceId())
        assertNull(moved.pendingVerifier())
    }

    @Test
    fun 예전_평문_값은_열_수_없어_지운다() {
        prefs.edit().putString("access", "plain-a").putString("refresh", "plain-r").putString("user", "plain-u").commit()
        val store = SharedPrefsSessionStore(prefs, newBox())
        assertNull(store.load())
        assertEquals(0, prefs.all.size)
    }

    @Test
    fun 지우면_세션만_사라지고_기기_id_는_남는다() {
        val store = SharedPrefsSessionStore(prefs, newBox())
        store.save(StoredSession("a", "r", "u"))
        val device = store.deviceId()
        store.clear()
        assertNull(store.load())
        assertEquals(device, store.deviceId())
    }
}
