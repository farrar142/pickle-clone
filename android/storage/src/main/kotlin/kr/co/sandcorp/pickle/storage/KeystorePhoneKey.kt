package kr.co.sandcorp.pickle.storage

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import kr.co.sandcorp.pickle.protocol.PhoneKey
import kr.co.sandcorp.pickle.protocol.base64Url
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/**
 * PC 승인에 서명하는 폰 열쇠. Android Keystore 안에 만들고 비밀 열쇠는 밖으로 나오지 않는다.
 * 백업·기기 이전으로 옮겨지지 않아 새 폰은 새 열쇠가 되고, PC 는 PC 에서 다시 등록해야 그 열쇠를 받는다.
 */
class KeystorePhoneKey : PhoneKey {
    private val keystore: KeyStore by lazy { KeyStore.getInstance(PROVIDER).apply { load(null) } }

    override val publicKey: String by lazy {
        if (!keystore.containsAlias(ALIAS)) create()
        base64Url(keystore.getCertificate(ALIAS).publicKey.encoded)
    }

    override fun sign(text: String): String {
        publicKey // 없으면 만든다.
        val signature = Signature.getInstance("SHA256withECDSA")
        signature.initSign(keystore.getKey(ALIAS, null) as PrivateKey)
        signature.update(text.toByteArray())
        return base64Url(signature.sign())
    }

    private fun create() {
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, PROVIDER).apply {
            initialize(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                    .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .build(),
            )
            generateKeyPair()
        }
    }

    private companion object {
        const val PROVIDER = "AndroidKeyStore"
        const val ALIAS = "pickle_pc_phone"
    }
}
