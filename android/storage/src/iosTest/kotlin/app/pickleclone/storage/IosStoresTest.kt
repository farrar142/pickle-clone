package app.pickleclone.storage

import app.pickleclone.protocol.OutboxEntry
import app.pickleclone.protocol.PcRecord
import app.pickleclone.protocol.StoredSession
import platform.Foundation.NSFileManager
import platform.Foundation.NSTemporaryDirectory
import platform.Foundation.NSUUID
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNull

class IosStoresTest {
    private val directory = NSTemporaryDirectory() + NSUUID().UUIDString
    private val item = MemoryItem()
    private val storage = AppStorage(directory, item)

    @AfterTest
    fun remove() {
        NSFileManager.defaultManager.removeItemAtPath(directory, null)
    }

    @Test
    fun `세션은 다시 열어도 같고 파일에 평문이 없다`() {
        val store = IosSessionStore(storage)
        store.save(StoredSession("access-AAA", "refresh-BBB", "user-CCC"))
        store.setPendingVerifier("verifier-DDD")
        store.setTrustToken("https://pickle.example.test", "trust-EEE")
        val device = store.deviceId()
        val again = IosSessionStore(AppStorage(directory, item))
        assertEquals(StoredSession("access-AAA", "refresh-BBB", "user-CCC"), again.load())
        assertEquals("verifier-DDD", again.pendingVerifier())
        assertEquals("trust-EEE", again.trustToken("https://pickle.example.test"))
        assertEquals(device, again.deviceId())
        val file = storage.file("pickle_session")
        for ((name, secret) in mapOf("access" to "access-AAA", "verifier" to "verifier-DDD", "device" to device)) {
            assertFalse(file.get(name)!!.contains(secret), name)
        }
    }

    @Test
    fun `로그아웃하면 세션과 캐시만 지우고 기기 id 는 남는다`() {
        val store = IosSessionStore(storage)
        store.save(StoredSession("a", "r", "u"))
        store.setReadyPickleName("p")
        store.setArchiveCache("[]")
        store.setChatCache("[]")
        store.setBundleCache("{}")
        val device = store.deviceId()
        store.clear()
        assertNull(store.load())
        assertNull(store.readyPickleName())
        assertNull(store.archiveCache())
        assertNull(store.chatCache())
        assertEquals("{}", store.bundleCache())
        assertEquals(device, store.deviceId())
    }

    @Test
    fun `키가 바뀌어 열 수 없으면 전부 지우고 로그아웃 상태로 시작한다`() {
        val store = IosSessionStore(storage)
        store.save(StoredSession("a", "r", "u"))
        val device = store.deviceId()
        item.value = ByteArray(32) { 9 }
        assertNull(store.load())
        assertNotEquals(device, store.deviceId())
    }

    @Test
    fun `못 보낸 말은 순서대로 남고 열 수 없으면 버린다`() {
        val entries = listOf(OutboxEntry("1", "안녕 \"x\""), OutboxEntry("2", "", "r1"))
        IosOutboxStore(storage).save(entries)
        assertEquals(entries, IosOutboxStore(AppStorage(directory, item)).load())
        assertFalse(storage.file("pickle_outbox").get("entries")!!.contains("clientId"))
        item.value = ByteArray(32) { 9 }
        assertEquals(emptyList(), IosOutboxStore(storage).load())
        assertNull(storage.file("pickle_outbox").get("entries"))
    }

    /** 파일 자리에 폴더를 두어 쓰기를 실패시킨다. */
    private fun block(name: String) {
        NSFileManager.defaultManager.createDirectoryAtPath("$directory/$name.json", withIntermediateDirectories = true, attributes = null, error = null)
    }

    @Test
    fun `캐시와 보낼 글은 쓰지 못해도 던지지 않는다`() {
        block("pickle_cache")
        block("pickle_outbox")
        IosSessionStore(storage).setChatCache("[]")
        IosOutboxStore(storage).save(listOf(OutboxEntry("1", "a")))
        IosOutboxStore(storage).save(emptyList())
    }

    @Test
    fun `세션을 쓰지 못하면 던진다`() {
        block("pickle_session")
        assertFailsWith<IllegalStateException> { IosSessionStore(storage).save(StoredSession("a", "r", "u")) }
    }

    @Test
    fun `캐시는 토큰과 다른 파일이다`() {
        val store = IosSessionStore(storage)
        store.save(StoredSession("a", "r", "u"))
        store.setChatCache("[]")
        store.setBundleCache("{}")
        assertNull(storage.file("pickle_session").get("chat_cache"))
        assertNull(storage.file("pickle_session").get("bundle_cache"))
        assertEquals("[]", store.chatCache())
    }

    @Test
    fun `PC 기록을 넣고 지운다`() {
        val store = IosPcStore(storage)
        val record = PcRecord("pc1", "집 PC", "pk", "phone", "u", "ask", 3, 1_800_000_000_000, null)
        assertEquals(true, store.isEmpty())
        store.put(record)
        store.put(record.copy(id = "pc2", declined = "all"))
        assertEquals(record, IosPcStore(storage).get("pc1"))
        assertEquals("all", store.get("pc2")?.declined)
        store.remove("pc1")
        store.remove("pc2")
        assertNull(store.get("pc1"))
        assertEquals(true, store.isEmpty())
    }
}
