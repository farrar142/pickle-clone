package app.pickleclone.vault

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

private class MemoryKeys : MasterKeyStore {
    val keys = mutableMapOf<String, ByteArray>()
    override fun load(userId: String) = keys[userId]?.copyOf()
    override fun save(userId: String, masterKey: ByteArray) {
        keys[userId] = masterKey.copyOf()
    }
    override fun delete(userId: String) {
        keys.remove(userId)
    }
}

private class MemoryBlockStore : BlockStore {
    val entries = mutableMapOf<String, Pair<ByteArray, Boolean>>()
    var endToEnd = true
    var failing = false

    private fun check() = check(!failing) { "Block Store 를 쓸 수 없다" }
    override fun get(key: String) = check().let { entries[key]?.first?.copyOf() }
    override fun put(key: String, bytes: ByteArray, cloud: Boolean) {
        check()
        entries[key] = bytes.copyOf() to cloud
    }
    override fun remove(key: String) {
        check()
        entries.remove(key)
    }
    override fun isEndToEndEncrypted() = endToEnd
}

class BackedUpMasterKeyStoreTest {
    private val blocks = MemoryBlockStore()
    private val old = BackedUpMasterKeyStore(MemoryKeys(), blocks)
    private val phone = MemoryKeys()
    private val new = BackedUpMasterKeyStore(phone, blocks)
    private val masterKey = ByteArray(32) { 'f'.code.toByte() }

    @Test
    fun `새 휴대폰은 사본에서 키를 찾아 기기에 둔다`() {
        old.save("user-a", masterKey)
        assertArrayEquals(masterKey, new.load("user-a"))
        assertArrayEquals(masterKey, phone.keys["user-a"])
    }

    @Test
    fun `사본이 없으면 키가 없다`() = assertNull(new.load("user-a"))

    @Test
    fun `로그아웃한 뒤 다른 계정은 그 키를 읽지 못한다`() {
        old.save("user-a", masterKey)
        assertNull(old.load("user-b"))
        assertNull(new.load("user-b"))
    }

    @Test
    fun `종단 간 암호화가 될 때만 클라우드 백업을 켠다`() {
        old.save("user-a", masterKey)
        blocks.endToEnd = false
        old.save("user-b", masterKey)
        assertEquals(listOf(true, false), blocks.entries.values.map { it.second })
    }

    @Test
    fun `이미 기기에 있던 키도 읽을 때 사본을 둔다`() {
        phone.save("user-a", masterKey)
        new.load("user-a")
        assertArrayEquals(masterKey, old.load("user-a"))
    }

    @Test
    fun `사본을 못 두어도 기기 키는 쓰고 다음에 다시 둔다`() {
        blocks.failing = true
        new.save("user-a", masterKey)
        assertArrayEquals(masterKey, new.load("user-a"))
        blocks.failing = false
        new.load("user-a")
        assertArrayEquals(masterKey, old.load("user-a"))
    }

    @Test
    fun `사본을 읽지 못한 것은 키 없음이 아니다`() {
        blocks.failing = true
        assertThrows(IllegalStateException::class.java) { new.load("user-a") }
    }

    @Test
    fun `함께 쓰는 사본은 서버의 키로 확인한 것만 둔다`() {
        val newer = ByteArray(32) { 'n'.code.toByte() }
        old.save("user-a", newer)
        val shared = BackedUpMasterKeyStore(phone, blocks, shared = true)
        shared.save("user-a", masterKey)
        shared.load("user-a")
        assertArrayEquals(newer, shared.syncedCopy("user-a"))
        shared.confirm("user-a")
        assertArrayEquals(masterKey, shared.syncedCopy("user-a"))
        assertNull(new.syncedCopy("user-a"))
    }

    @Test
    fun `지우면 사본에서 되살아나지 않는다`() {
        old.save("user-a", masterKey)
        old.delete("user-a")
        assertNull(old.load("user-a"))
    }
}
