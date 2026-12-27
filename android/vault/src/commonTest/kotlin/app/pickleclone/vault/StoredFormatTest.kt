package app.pickleclone.vault

import app.pickleclone.crypto.ed25519Sign
import kotlin.test.Test

/** 릴리스 android-525 가 낸 값. 저장 형식이나 암호문이 바뀌면 옛 설치가 저장한 것을 읽지 못한다. */
class StoredFormatTest {
    private val masterKey = ByteArray(32) { it.toByte() }
    private val keys = AccountKeys.derive(masterKey)
    private val id = ByteArray(16) { (it + 1).toByte() }
    private val nonce = ByteArray(12) { (it + 2).toByte() }

    @Test
    fun `계정 키`() {
        assertEquals("mOBRnrP2so3bKn_nT8iju_jBrkxWKGnsEcjNSI4PFqI", keys.signPk)
        assertEquals("tNV8viXQkrOf1Wi0No91HqraQtAg34o5Rd42imUTvkk", keys.logPk)
        assertEquals("4480a72dfbec5937", keys.keyId)
    }

    @Test
    fun `저장한 기록은 같은 바이트이고 열린다`() {
        val plaintext = VaultValues.secretPlaintext("가짜 값 fake", "SECRET_FAKE", Sites.Places(listOf("example.com", "tel:+821000000000")))
        val record = Records.seal(keys, "user-fake", RecordKind.VAULT_SECRET, plaintext, id = id, nonce = nonce)
        assertEquals(PINNED, record)
        assertEquals("""{"value":"가짜 값 fake"}""", VaultValues.valuePlaintext("가짜 값 fake").decodeToString())
        assertArrayEquals(plaintext, Records.open(keys, PINNED))
        assertEquals("""{"number":"0000000000000000","cvc":"000"}""", VaultValues.cardPlaintext("0000000000000000", "000").decodeToString())
    }

    @Test
    fun `묶음 서명`() {
        assertEquals(
            "gCBAfn5mdB9HvIhdBek6e3-l9qf7vQploqc3xNRFiq6aFWapk98v2LW06QNMDZ_RMXrXy0nKnHz82q5bzfzZCQ",
            Bind.item(keys, "user-fake", listOf("r1", "r2"), listOf("example.com"), false),
        )
        assertEquals(
            "rPY4THbwfgV7nY35BpYP6A7eXuD75cPJWpddIV5scwCEoeNUAo5-BkUBbUFWW4200tnzlKpuJ2pd-7mpsOkTCg",
            Bind.cardSite(keys, "user-fake", "r1", listOf("example.com")),
        )
        assertEquals(
            "RwVy9BEJbxYnmEUrbfRDreXKurfByJtnr6QfJZjHKi_ZYWOSMNfH_Rd72kftBuAWRXhQPD0DBzEQBJpvGzLsCg",
            Bind.keyProof(keys, "user-fake", "challenge-fake"),
        )
    }

    @Test
    fun `노드에 보내는 봉투`() {
        val list = ListRequests.sign(keys, LogFamily.SETTING, nonce = ByteArray(16) { 3 })
        assertEquals(
            "eyJ2Ijo0LCJ0eXBlIjoibGlzdF9yZXF1ZXN0Iiwibm9uY2UiOiJBd01EQXdNREF3TURBd01EQXdNREF3Iiwic2lnbl9wayI6" +
            "Im1PQlJuclAyc28zYktuX25UOGlqdV9qQnJreFdLR25zRWNqTlNJNFBGcUkiLCJmYW1pbHkiOiJzIiwiYWZ0ZXIiOiIiLCJ1" +
            "bnRpbF9tcyI6MCwibWF4X25hbWVzIjoxMDAwLCJzaWZ0Ijp0cnVlfQ",
            list.request.body,
        )
        assertEquals(
            "icu213RgMPbedIFtmgIXTFamr4dIgUhMGWE7w60fPTJIqRKx3jrD8Japhe9IeFsTQEPouaDLyxgYFxxybH92Cw",
            list.request.sig,
        )
        val node = VerifiedNode("node-fake", ByteArray(32), x25519Public(ByteArray(32) { 9 }))
        val sent = Commands.seal(
            keys, node, "user-fake", "challenge-fake", Command.Off(firstGen = 7),
            nonce = ByteArray(16) { 4 }, seed = ByteArray(32) { 5 },
        )
        assertEquals("QCgCquJVAYYebaAC758-EFuSlsPjyQyS5gDsmg_1Jlc", sent.envelope.enc)
        assertEquals(
            "dL2a5X5XrvX2jG5xcNMP5Us5iYf7ysCe8aR2MCvFN-c5hBgWwRRdAZ4KJjfl744N3j7bK1V3sYoQaFB9QVRqY7p_v2IUA1PZ" +
            "O2iXBWSeHWUC4-Pvt1BzVQmnYCzu7HMVmXmdHRw0gCO35uTvm_aAKqUm_xbhU6lLgcWlP4tdc-BRxpuI940SR2eXYOv85yF2" +
            "v9kIT-OVvuBrBYB7LD2xKlczaassIyMUEFIlLRkAUUY9jtp_BqYDLYc5rKgsfLPxB4cMVhZBQalfqM1jfHfijm2MUU1xYtOi" +
            "lYAnOx9qnqKOPd6VYEx3LY97lTIZv8nQt7jzXmxuX67Vskf2OKj5Xoi-Kn-_6wxhFeN5brnkvqfQW2-kAP4fCWeHCo08hX_I" +
            "lC1LcgVqyY6cmGHH3LsUn-0zI5jaswvO2F24b5gM5xQ9SA80ctfWPJKhuX1gEb1_8e7k5IarZqds2I0kv-lDpR40Nl7qs75X" +
            "WvsVolk2A8lg5s6BsunaMTGjwWEdVxXSrmBNx9wAQ-AQRyYDDdKCqPpdfQiv7Uu3dWV0lMndARQc19Na619AN5FpkoRJT0TB" +
            "Dbz7LorzlTWsPleifeBKs1mvd0S2rkkL-WohsLZIQ17sTIgv5mvmC3_E1xPaef2N15ffXMcs-2nm9OyOAyqSy0KtE8-mW0-2" +
            "tWCa8ZS02IgzsMcp7qXxPrxTSuu0jqq4e6O2ow",
            sent.envelope.ct,
        )
    }
}

private val PINNED = VaultRecord(
    v = 1,
    id = "AQIDBAUGBwgJCgsMDQ4PEA",
    user_id = "user-fake",
    key_id = "4480a72dfbec5937",
    custody = "enclave",
    kind = "vault_secret",
    provider = "vault",
    nonce = "AgMEBQYHCAkKCwwN",
    ct = "K3b5m8FBiJOYp-R2vVoqMRhGAkvSGSxLyZX_vpd6LyU9R6kpHi2IhnQShKcsj_DL8nH2kX8HFZPzTeGv-XTgOdJT18uPqiU0" +
            "3s7P4E3gqDxv8MpdWSCJ1scyZRQ5fGiM1tgbiL_jzm9X81fOihJ2plRoauV6E_ETn3e-RLHMJZdYx5lOlJF6a0ph8ECZbdNQ" +
            "q5BpDiMIvh1momBri0CHMTvcVTeDwuCyJv0QcfUMhCsDDzWZlBE86Rgcd5c-CoOUGSsFpXSHp3Dt-bSAcfKnEDuR2JP-suwa" +
            "SDeK_jVkXk8AA6VUMVVblPQugj6qw1xm1L8IQUxN6pO0BZjyvEWxTE9ZQKKXB4Ksmtg9qHcj8DY",
)
