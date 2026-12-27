package app.pickleclone

import android.Manifest
import android.app.Application
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.core.app.ActivityOptionsCompat
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.emptyFlow
import app.pickleclone.call.CallBackend
import app.pickleclone.call.CallController
import app.pickleclone.call.CallForeground
import app.pickleclone.call.CallNotice
import app.pickleclone.call.CallTransport
import app.pickleclone.call.TransportEvent
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CallAvailability
import app.pickleclone.protocol.CallJoin
import app.pickleclone.ui.call.CallEntry
import app.pickleclone.ui.call.LocalCall
import app.pickleclone.ui.call.rememberStartCall
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** 통화 버튼에서 시작까지의 권한 흐름. 권한 창의 답은 시험이 준다. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class CallPermissionTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val asked = mutableListOf<String>()
    private var answering = 0
    private var started = 0

    private val registry = object : ActivityResultRegistry() {
        override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?) {
            asked += input as String
            answering = requestCode
        }
    }

    private val calls = CallController(
        CoroutineScope(Dispatchers.Unconfined),
        object : CallBackend {
            override suspend fun create(): ApiResult<CallJoin> = ApiResult.Ok(CallJoin("c${++started}", "ws://lk", "t"))

            override suspend fun end(callId: String, reason: String) {}
        },
        {
            object : CallTransport {
                override suspend fun connect(url: String, token: String, onEvent: (TransportEvent) -> Unit) {}

                override suspend fun setMuted(muted: Boolean) {}

                override fun setSpeaker(on: Boolean) {}

                override fun close() {}
            }
        },
        object : CallForeground {
            override fun start(pickleName: String) {}

            override fun stop() {}
        },
        emptyFlow(),
        now = { 0 },
    )

    private fun lifecycle(state: Lifecycle.State) = rule.activityRule.scenario.moveToState(state)

    private fun button(): () -> Unit {
        var start: ((String) -> Unit)? = null
        val owner = object : ActivityResultRegistryOwner {
            override val activityResultRegistry = registry
        }
        rule.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides owner, LocalCall provides CallEntry(calls) { CallAvailability(true) }) {
                start = rememberStartCall()
            }
        }
        rule.waitForIdle()
        return { rule.runOnIdle { start!!("삐뺘") } }
    }

    private fun answer(granted: Boolean) = rule.runOnIdle { dispatch(granted) }

    private fun dispatch(granted: Boolean) {
        if (granted) shadowOf(ApplicationProvider.getApplicationContext<Application>()).grantPermissions(asked.last())
        registry.dispatchResult(answering, granted)
    }

    @Test
    fun 마이크_다음에_알림을_묻고_거절해도_통화가_된다() {
        val call = button()
        call()
        answer(granted = true)
        rule.runOnIdle { assertEquals(0, started) }
        answer(granted = false)
        rule.runOnIdle {
            assertEquals(listOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS), asked)
            assertEquals(1, started)
        }
        rule.runOnIdle { calls.end() }
        call()
        rule.runOnIdle {
            assertEquals(2, started)
            assertEquals(2, asked.size)
        }
    }

    @Test
    fun 마이크_창과_알림_창을_거쳐_허락하면_한_번_누름으로_통화_하나가_시작된다() {
        button()()
        // 권한 창이 뜨면 화면이 멈췄다가 답과 함께 돌아온다.
        for (i in 1..2) {
            lifecycle(Lifecycle.State.STARTED)
            // 멈춘 화면은 다시 그리지 않아 [answer] 의 idle 기다림이 제한 시간까지 간다.
            rule.runOnUiThread { dispatch(granted = true) }
            lifecycle(Lifecycle.State.RESUMED)
        }
        rule.waitForIdle()
        rule.runOnIdle {
            assertEquals(listOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS), asked)
            assertEquals(1, started)
            assertNull(calls.state.value!!.notice)
        }
    }

    @Test
    fun 설정에서_마이크를_켜고_돌아와_누르면_알림을_묻고_통화_하나가_시작된다() {
        val call = button()
        shadowOf(rule.activity.packageManager).setShouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO, false)
        call()
        answer(granted = false)
        lifecycle(Lifecycle.State.CREATED)
        shadowOf(ApplicationProvider.getApplicationContext<Application>()).grantPermissions(Manifest.permission.RECORD_AUDIO)
        lifecycle(Lifecycle.State.RESUMED)
        call()
        answer(granted = true)
        rule.runOnIdle {
            assertEquals(listOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS), asked)
            assertEquals(1, started)
            assertNull(calls.state.value!!.notice)
        }
    }

    @Test
    fun 채팅에서_이미_알림을_물었으면_다시_묻지_않는다() {
        ApplicationProvider.getApplicationContext<Application>().getSharedPreferences("notification_ask", 0).edit().putInt("count", 1).commit()
        shadowOf(ApplicationProvider.getApplicationContext<Application>()).grantPermissions(Manifest.permission.RECORD_AUDIO)
        button()()
        rule.runOnIdle {
            assertEquals(emptyList<String>(), asked)
            assertEquals(1, started)
        }
    }

    @Test
    fun 거절_뒤_창이_더_뜨지_않으면_막힘으로_알린다() {
        val call = button()
        shadowOf(rule.activity.packageManager).setShouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO, true)
        call()
        answer(granted = false)
        rule.runOnIdle {
            assertEquals(CallNotice.MicDenied, calls.state.value!!.notice)
            calls.dismiss()
        }
        shadowOf(rule.activity.packageManager).setShouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO, false)
        call()
        answer(granted = false)
        rule.runOnIdle {
            assertEquals(CallNotice.MicBlocked, calls.state.value!!.notice)
            assertEquals(0, started)
        }
    }
}
