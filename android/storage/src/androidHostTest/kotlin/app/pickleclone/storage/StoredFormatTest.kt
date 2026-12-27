package app.pickleclone.storage

import android.content.Context
import android.content.SharedPreferences
import app.pickleclone.protocol.OutboxEntry
import app.pickleclone.protocol.PcRecord
import app.pickleclone.protocol.StoredSession
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import javax.crypto.spec.SecretKeySpec

/** 배포한 앱(android-528)이 저장한 형식. 값이 바뀌면 덮어 설치한 사용자의 저장 값을 읽지 못한다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class StoredFormatTest {
    private val box = AesGcmBox { SecretKeySpec(ByteArray(32) { it.toByte() }, "AES") }

    private fun prefs(file: String, vararg values: Pair<String, String>): SharedPreferences =
        RuntimeEnvironment.getApplication().getSharedPreferences(file, Context.MODE_PRIVATE)
            .also { p -> p.edit().apply { values.forEach { putString(it.first, it.second) } }.commit() }

    @Test
    fun 로그인_값() {
        val store = SharedPrefsSessionStore(
            prefs(
                "pickle_session",
                "access" to "AAAAAAAAAAAAAAABdLXcmTeHHS8EfE3nRPvpfRzB14q/rLjy",
                "refresh" to "AAAAAAAAAAAAAAACuxRID9E4svyI5O9a+F5ZiDloJ2mswY9zdQ==",
                "user" to "AAAAAAAAAAAAAAADeFdrwXtHS0w6yC/4Y9X/QbRbn3cnVQ==",
                "device" to "AAAAAAAAAAAAAAAEfy27aOqUdiyKmOYUilkO6GQLx8TxKoX7",
                "trust:https://example.test" to "AAAAAAAAAAAAAAAF7NO3EbeTpLcPNMg6uFISbJq2OT/LhDI=",
            ),
            box,
        )
        assertEquals(StoredSession("access-1", "refresh-1", "user-1"), store.load())
        assertEquals("device-1", store.deviceId())
        assertEquals("trust-1", store.trustToken("https://example.test"))
    }

    @Test
    fun 로그인_진행_값과_캐시의_이름() {
        val names = listOf("verifier", "connect_verifier", "ready_pickle", "archive_cache", "chat_cache", "bundle_cache", "pending_contact", "pending_invite")
        val store = SharedPrefsSessionStore(prefs("pickle_session", *names.map { it to box.seal(it) }.toTypedArray()), box)
        assertEquals(
            names,
            listOf(
                store.pendingVerifier(), store.connectVerifier(), store.readyPickleName(), store.archiveCache(),
                store.chatCache(), store.bundleCache(), store.pendingContact(), store.pendingInvite(),
            ),
        )
    }

    @Test
    fun 보낼_메시지() {
        val store = SharedPrefsOutboxStore(prefs("pickle_outbox", "entries" to "AAAAAAAAAAAAAAAG1qSjjWBzIK9nvSF0+rBC3HmoNzv+xdbCBkZSgPiZpHP7I1tOxBTSaXLCokIdhlVYMf3uJtc6yvb4WpciHSswi0tmNE2dr4AQjq9P4sgim6uyDijPI05dkB4wMRb5mHejzA=="), box)
        assertEquals(listOf(OutboxEntry("c1", "안녕", null), OutboxEntry("c2", "b", "r2")), store.load())
    }

    @Test
    fun PC_기록() {
        val json = """{"name":"n","pcPublicKey":"pc","phonePublicKey":"ph","userId":"u","level":"ask","serial":2,"issuedAt":3}"""
        val store = SharedPrefsPcStore(prefs("pickle_pcs", "id1" to json, "id2" to json.dropLast(1) + ""","declined":"auto"}"""))
        assertEquals(PcRecord("id1", "n", "pc", "ph", "u", "ask", 2, 3, null), store.get("id1"))
        assertEquals("auto", store.get("id2")?.declined)
    }
}
