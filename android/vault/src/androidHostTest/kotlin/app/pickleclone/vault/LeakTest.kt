package app.pickleclone.vault

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LeakTest {
    @Test
    fun `글로 바꿔도 키와 값이 나오지 않는다`() {
        AccountKeys.derive(AccountKeys.newMasterKey()).use { account ->
            val secrets = listOf(B64u.encode(account.userKeyBytes()), B64u.encode(account.logPrivateKey()), "fake-secret-value")
            val shown = listOf(
                account.toString(),
                Command.Deposit("fake", "ONCE_FAKE", Sites.Everywhere, "fake-secret-value").toString(),
                NamedSecret("SECRET_FAKE", Sites.Everywhere, "device", "fake-secret-value").toString(),
            )
            for (secret in secrets) for (text in shown) assertFalse(text.contains(secret))
        }
    }

    @Test
    fun `모듈은 로그를 쓰지 않는다`() {
        val logging = Regex("android\\.util\\.Log|println\\(|printStackTrace|Logger")
        val offenders = listOf("src/commonMain", "src/androidMain", "src/iosMain").asSequence().flatMap { File(it).walk() }.filter { it.extension == "kt" && logging.containsMatchIn(it.readText()) }.map { it.name }.toList()
        assertEquals(emptyList<String>(), offenders)
        assertTrue(File("src/commonMain").walk().any { it.extension == "kt" })
    }
}
