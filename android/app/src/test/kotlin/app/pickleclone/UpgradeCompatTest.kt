package app.pickleclone

import android.content.Context
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.push.PushNotifier
import app.pickleclone.storage.SecretBox
import app.pickleclone.storage.SharedPrefsOutboxStore
import app.pickleclone.storage.SharedPrefsPcStore
import app.pickleclone.storage.SharedPrefsSessionStore
import app.pickleclone.vault.SharedPrefsPendingKeyStore
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 코드 패키지가 바뀐 앱을 덮어 깔아도 앞 판이 남긴 아이콘·알림·저장 값을 그대로 쓴다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class UpgradeCompatTest {
    private val context: Context = ApplicationProvider.getApplicationContext()

    /** 앞 판의 파일·키 이름을 글자 그대로 적어 넣는다. */
    private fun put(file: String, vararg values: Pair<String, String>) {
        context.getSharedPreferences(file, Context.MODE_PRIVATE).edit().apply { values.forEach { putString(it.first, it.second) } }.commit()
    }

    @Test
    fun 런처_이름은_설치_ID_에서_만든_옛_이름이다() {
        val name = "${BuildConfig.BASE_APPLICATION_ID}.MainActivity"
        // debug 빌드에는 미리보기 화면의 런처 항목도 있어, 앱의 것이 목록에 있는지 본다.
        val launchers = context.packageManager.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setPackage(context.packageName), 0)
        val launcher = launchers.map { it.activityInfo }.single { it.name == name }
        assertEquals(MainActivity::class.java.name, launcher.targetActivity)
    }

    @Test
    fun 옛_알림의_동작_이름은_그대로다() {
        val base = BuildConfig.BASE_APPLICATION_ID
        assertEquals("$base.OPEN_CHAT", PushNotifier.ACTION_OPEN_CHAT)
        assertEquals("$base.OPEN_CARD", PushNotifier.ACTION_OPEN_CARD)
        assertEquals("$base.OPEN_PHONE", PushNotifier.ACTION_OPEN_PHONE)
    }

    @Test
    fun 앞_판이_남긴_저장_값을_읽는다() {
        val plain = object : SecretBox {
            override fun seal(plain: String) = plain
            override fun open(sealed: String) = sealed
        }
        put("pickle_session", "access" to "a", "refresh" to "r", "user" to "u")
        put("pickle_outbox", "entries" to """[{"clientId":"c","text":"t"}]""")
        put("pickle_pcs", "pc1" to """{"name":"n","pcPublicKey":"p","phonePublicKey":"q","userId":"u","level":"ask","serial":1,"issuedAt":2}""")
        put("pickle_vault_ui", "userId" to "u")
        put("pickle_server", "url" to "https://example.test", "pin" to "f")

        assertEquals("u", SharedPrefsSessionStore(context, plain).load()?.userId)
        assertEquals("c", SharedPrefsOutboxStore(context, plain).load().single().clientId)
        assertEquals("n", SharedPrefsPcStore(context).get("pc1")?.name)
        assertEquals("u", SharedPrefsPendingKeyStore(context).pending?.userId)
        assertEquals(true, SelfServer.saved(context))
    }
}
