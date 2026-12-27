package app.pickleclone.vault

import android.content.Context
import app.pickleclone.crypto.randomBytes
import java.security.GeneralSecurityException
import java.security.MessageDigest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** AndroidKeyStore 는 JVM 에 없어 감싸기만 가짜다. */
private class FakeWrapper(private val key: ByteArray = randomBytes(32)) : KeyWrapper {
    override fun wrap(plaintext: ByteArray, aad: ByteArray): ByteArray {
        val nonce = randomBytes(12)
        return nonce + chacha(true, key, nonce, aad, plaintext)
    }

    override fun unwrap(wrapped: ByteArray, aad: ByteArray): ByteArray = try {
        chacha(false, key, wrapped.copyOf(12), aad, wrapped.copyOfRange(12, wrapped.size))
    } catch (_: VaultCryptoException) {
        throw GeneralSecurityException("풀 수 없다")
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class MasterKeyStoreTest {
    private val context: Context = RuntimeEnvironment.getApplication()
    private val wrapper = FakeWrapper()
    private val store = KeystoreMasterKeyStore(context, wrapper)
    private val masterKey = MessageDigest.getInstance("SHA-256").digest("fake-master-key".toByteArray())
    private val preferences get() = context.getSharedPreferences(KeystoreMasterKeyStore.FILE, Context.MODE_PRIVATE)

    @Before
    fun save() = store.save("user-a", masterKey)

    @Test
    fun `저장한 사용자만 읽고 지우면 없다`() {
        assertArrayEquals(masterKey, KeystoreMasterKeyStore(context, wrapper).load("user-a"))
        assertNull(store.load("user-b"))
        store.delete("user-a")
        assertNull(store.load("user-a"))
    }

    @Test
    fun `저장한 상태에 MK 평문이 없다`() {
        val stored = preferences.all.values.joinToString()
        assertFalse(stored.contains(B64u.encode(masterKey)))
        assertFalse(hex(B64u.decode(preferences.getString("user-a", "")!!)!!).contains(hex(masterKey)))
    }

    @Test
    fun `다른 사용자 자리로 옮긴 사본과 감싼 키를 잃은 사본은 풀리지 않는다`() {
        preferences.edit().putString("user-b", preferences.getString("user-a", null)).commit()
        assertNull(store.load("user-b"))
        assertNull(KeystoreMasterKeyStore(context, FakeWrapper()).load("user-a"))
    }

    /** 릴리스 android-525 의 자리: 파일 `pickle_vault_keys`, 열쇠는 사용자 id, 값은 감싼 MK 의 base64url. */
    @Test
    fun `직전 릴리스가 저장한 자리를 그대로 읽고 쓴다`() {
        val calls = mutableListOf<Pair<String, String>>()
        val fixed = object : KeyWrapper {
            override fun wrap(plaintext: ByteArray, aad: ByteArray) = byteArrayOf(1, 2, 3).also { calls += "wrap" to aad.decodeToString() }

            override fun unwrap(wrapped: ByteArray, aad: ByteArray): ByteArray {
                assertArrayEquals(byteArrayOf(4, 5, 6), wrapped)
                calls += "unwrap" to aad.decodeToString()
                return masterKey
            }
        }
        val released = context.getSharedPreferences("pickle_vault_keys", Context.MODE_PRIVATE)
        released.edit().putString("user-old", "BAUG").commit()

        assertArrayEquals(masterKey, KeystoreMasterKeyStore(context, fixed).load("user-old"))
        KeystoreMasterKeyStore(context, fixed).save("user-new", masterKey)

        assertEquals("AQID", released.getString("user-new", null))
        assertEquals(listOf("unwrap" to "pickle.vault.v1.master-key\nuser-old", "wrap" to "pickle.vault.v1.master-key\nuser-new"), calls)
    }
}
