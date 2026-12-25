package app.pickleclone

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.Context
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import app.pickleclone.protocol.StoredSession
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class TimeZoneReportTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val jobs = context.getSystemService(JobScheduler::class.java)
    private val server = FakeServer()
    private val harness = Harness(server)

    @After
    fun close() = server.shutdown()

    private fun signIn() = harness.store.save(StoredSession("a", "r", "u1"))

    private fun broadcast(signedIn: Boolean) = TimeZoneReceiver { signedIn }.onReceive(context, Intent(Intent.ACTION_TIMEZONE_CHANGED))

    @Test
    fun `앱이 꺼져 있어도 시간대 방송을 받게 선언돼 있다`() {
        val names = context.packageManager.queryBroadcastReceivers(Intent(Intent.ACTION_TIMEZONE_CHANGED), 0).map { it.activityInfo.name }
        assertTrue(TimeZoneReceiver::class.java.name in names)
    }

    @Test
    fun `로그인한 때에만 연결을 기다리는 일감 하나를 남긴다`() {
        broadcast(signedIn = false)
        assertNull(jobs.getPendingJob(TimeZoneJob.ID))

        broadcast(signedIn = true)
        broadcast(signedIn = true)
        val job = jobs.allPendingJobs.single()
        assertEquals(JobInfo.NETWORK_TYPE_ANY, @Suppress("DEPRECATION") job.networkType)
        assertTrue(job.isPersisted)
    }

    @Test
    fun `조회 하나를 시간대와 함께 보낸다`() = runBlocking {
        signIn()
        server.on("GET", "/v1/me", """{"user":{"id":"u1"},"onboardingStep":"done"}""")
        assertTrue(reportTimeZone(harness.sessions, harness.api))
        assertEquals(java.util.TimeZone.getDefault().id, server.requests.single().getHeader("X-Time-Zone"))
    }

    @Test
    fun `닿지 못하면 다시 하고, 로그아웃했으면 보내지 않는다`() = runBlocking {
        assertTrue(reportTimeZone(harness.sessions, harness.api))
        assertTrue(server.requests.isEmpty())
        signIn()
        server.drop("GET", "/v1/me")
        assertFalse(reportTimeZone(harness.sessions, harness.api))
    }
}
