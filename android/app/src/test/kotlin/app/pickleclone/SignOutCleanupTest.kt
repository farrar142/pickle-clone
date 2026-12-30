package app.pickleclone

import android.Manifest
import android.app.Application
import android.app.NotificationManager
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.protocol.InMemoryOutboxStore
import app.pickleclone.protocol.OutboxEntry
import app.pickleclone.protocol.RedeemResponse
import app.pickleclone.protocol.UserSummary
import app.pickleclone.push.AppForeground
import app.pickleclone.push.PickleMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

class LeftoverApp : SignedInApp() {
    val outboxSeen = InMemoryOutboxStore()

    override fun newOutboxStore() = outboxSeen
}

/** 로그아웃하거나 계정이 바뀌면 기기에 남은 것을 비운다. 진짜 앱 조립으로 본다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = LeftoverApp::class)
class SignOutCleanupTest {
    private val app get() = ApplicationProvider.getApplicationContext<LeftoverApp>()
    private val unsent = OutboxEntry("c1", "보낼 말")

    @After
    fun shutdown() = app.fake.shutdown()

    private fun reject(code: Int = 401) = MockResponse().setResponseCode(code).setHeader("content-type", "application/json").setBody("""{"error":{"code":"invalid_refresh","message":"x"}}""")

    @Test
    fun `세션이 만료되면 대기 중인 말을 비운다`() = runBlocking {
        app.fake.handler = { if (it.path == "/v1/auth/refresh") reject() else null }
        app.outboxSeen.save(listOf(unsent))

        app.sessions.refresh("access")

        assertEquals(emptyList<OutboxEntry>(), app.outboxSeen.load())
    }

    @Test
    fun `로그아웃하면 대기 중인 말을 비운다`() = runBlocking {
        app.outboxSeen.save(listOf(unsent))

        app.sessions.signOut()

        assertEquals(emptyList<OutboxEntry>(), app.outboxSeen.load())
    }

    private val data = mapOf("type" to "briefing", "title" to "브리핑")

    private fun shown() = shadowOf(app.getSystemService(NotificationManager::class.java)).allNotifications.size

    private fun push() = Robolectric.buildService(PickleMessagingService::class.java).create().get()
        .onMessageReceived(RemoteMessage.Builder("app@example.invalid").setData(data).build())

    @Test
    fun `로그아웃하면 떠 있는 알림을 거두고, 그 뒤에 온 푸시는 버린다`() = runBlocking {
        shadowOf(app as Application).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        AppForeground.reset()
        push()
        assertEquals(1, shown())

        app.sessions.signOut()
        assertEquals(0, shown())

        push()
        assertEquals(0, shown())
    }

    @Test
    fun `다른 계정으로 들어오면 앞에 남은 말을 비우고, 같은 계정의 토큰 교체는 그대로 둔다`() {
        app.outboxSeen.save(listOf(unsent))
        app.sessions.signIn(RedeemResponse("a2", "r2", 900, UserSummary("u1", onboardingStep = "done")))
        assertEquals(listOf(unsent), app.outboxSeen.load())

        app.sessions.signIn(RedeemResponse("a3", "r3", 900, UserSummary("u2", onboardingStep = "done")))
        assertEquals(emptyList<OutboxEntry>(), app.outboxSeen.load())
    }
}
