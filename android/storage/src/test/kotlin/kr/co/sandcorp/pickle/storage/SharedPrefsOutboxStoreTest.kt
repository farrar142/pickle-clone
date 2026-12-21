package kr.co.sandcorp.pickle.storage

import android.content.Context
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import kr.co.sandcorp.pickle.protocol.OutboxEntry
import javax.crypto.KeyGenerator

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class SharedPrefsOutboxStoreTest {
    private val ctx: Context = RuntimeEnvironment.getApplication()
    private fun newBox() = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey().let { k -> AesGcmBox { k } }
    private val prefs get() = ctx.getSharedPreferences(SharedPrefsOutboxStore.FILE, Context.MODE_PRIVATE)

    @Test
    fun 저장한_말을_다시_읽고_파일에는_평문이_없다() {
        val box = newBox()
        SharedPrefsOutboxStore(prefs, box).save(listOf(OutboxEntry("c1", "비밀 말 \"따옴표\"\n둘째 줄"), OutboxEntry("c2", "둘")))
        assertEquals(listOf(OutboxEntry("c1", "비밀 말 \"따옴표\"\n둘째 줄"), OutboxEntry("c2", "둘")), SharedPrefsOutboxStore(prefs, box).load())
        assertFalse(prefs.all.values.joinToString().contains("비밀"))
    }

    @Test
    fun 비우면_지워지고_열_수_없는_값은_버린다() {
        val store = SharedPrefsOutboxStore(prefs, newBox())
        store.save(listOf(OutboxEntry("c1", "a")))
        store.save(emptyList())
        assertEquals(emptyList<OutboxEntry>(), store.load())
        SharedPrefsOutboxStore(prefs, newBox()).save(listOf(OutboxEntry("c1", "a")))
        assertEquals(emptyList<OutboxEntry>(), store.load()) // 다른 키로 봉인된 값
        assertEquals(emptyList<OutboxEntry>(), prefs.all.keys.toList())
    }
}
