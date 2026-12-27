package app.pickleclone.storage

import kotlin.io.encoding.Base64
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.cinterop.*
import platform.CoreFoundation.CFRelease
import platform.Foundation.CFBridgingRetain
import platform.Security.*

/** 테스트 실행 파일에서는 Secure Enclave 를 쓸 수 없어 저장하지 않는 소프트웨어 P-256 키로 형식을 본다. */
class PhoneKeyTest {
    private val private = randomP256Key()
    private val key = SecureEnclavePhoneKey { private }
    private val url = Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT_OPTIONAL)

    @Test
    fun `공개 키는 SPKI 이고 서명은 그 키로 확인된다`() {
        val spki = url.decode(key.publicKey)
        assertEquals(91, spki.size)
        assertEquals("3059301306072a8648ce3d020106082a8648ce3d03010703420004", spki.copyOf(27).toHexString())

        val public = SecKeyCopyPublicKey(private)!!
        val data = CFBridgingRetain("명령".encodeToByteArray().toData())
        val signature = CFBridgingRetain(url.decode(key.sign("명령")).toData())
        try {
            assertTrue(
                SecKeyVerifySignature(public, kSecKeyAlgorithmECDSASignatureMessageX962SHA256, data?.reinterpret(), signature?.reinterpret(), null),
            )
        } finally {
            CFRelease(signature)
            CFRelease(data)
            CFRelease(public)
        }
    }
}
