package kr.co.sandcorp.pickle.vault

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** MK 를 사용자 id 별로 둔다. 로그아웃해도 남고, 다른 계정은 그 키를 읽지 않는다. */
interface MasterKeyStore {
    /** 이 기기에 그 사용자의 키가 없거나 더는 풀 수 없으면 `null`. 받은 배열은 쓰고 `fill(0)` 한다. */
    fun load(userId: String): ByteArray?

    fun save(userId: String, masterKey: ByteArray)

    fun delete(userId: String)
}

/** 기기 밖으로 나가지 않는 키로 감싼다. `aad` 가 다르면 풀리지 않는다. */
interface KeyWrapper {
    fun wrap(plaintext: ByteArray, aad: ByteArray): ByteArray

    fun unwrap(wrapped: ByteArray, aad: ByteArray): ByteArray
}

/** Android Keystore 의 AES-256-GCM 키. 결과는 `IV(12) || 암호문`. */
class AndroidKeyWrapper(private val alias: String = "pickle.vault.master") : KeyWrapper {
    override fun wrap(plaintext: ByteArray, aad: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key() ?: create())
        cipher.updateAAD(aad)
        return cipher.iv + cipher.doFinal(plaintext)
    }

    override fun unwrap(wrapped: ByteArray, aad: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        val key = key() ?: throw GeneralSecurityException("감싼 키가 없다")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, wrapped, 0, IV_BYTES))
        cipher.updateAAD(aad)
        return cipher.doFinal(wrapped, IV_BYTES, wrapped.size - IV_BYTES)
    }

    private fun key(): SecretKey? = KeyStore.getInstance(PROVIDER).run {
        load(null)
        getKey(alias, null) as SecretKey?
    }

    private fun create(): SecretKey {
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER)
        val purposes = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        generator.init(
            KeyGenParameterSpec.Builder(alias, purposes)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    private companion object {
        const val PROVIDER = "AndroidKeyStore"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_BYTES = 12
    }
}

/** 감싼 사본만 앱 전용 SharedPreferences 에 둔다. 새 휴대폰용 사본은 [BackedUpMasterKeyStore] 가 더한다. */
class KeystoreMasterKeyStore(context: Context, private val wrapper: KeyWrapper = AndroidKeyWrapper()) : MasterKeyStore {
    private val preferences = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    override fun load(userId: String): ByteArray? {
        val stored = preferences.getString(userId, null)?.let(B64u::decode) ?: return null
        return try {
            wrapper.unwrap(stored, aad(userId))
        } catch (_: GeneralSecurityException) {
            null
        }
    }

    override fun save(userId: String, masterKey: ByteArray) {
        require(userId.isNotEmpty() && masterKey.size == AccountKeys.MASTER_KEY_BYTES)
        val wrapped = wrapper.wrap(masterKey, aad(userId))
        check(preferences.edit().putString(userId, B64u.encode(wrapped)).commit()) { "키를 저장하지 못했다" }
    }

    override fun delete(userId: String) {
        check(preferences.edit().remove(userId).commit()) { "키를 지우지 못했다" }
    }

    private fun aad(userId: String): ByteArray = "pickle.vault.v1.master-key\n$userId".toByteArray()

    companion object {
        const val FILE = "pickle_vault_keys"
    }
}
