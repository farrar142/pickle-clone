package app.pickleclone.designsystem

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.runComposeUiTest
import androidx.navigationevent.DirectNavigationEventInput
import androidx.navigationevent.NavigationEvent
import androidx.navigationevent.NavigationEventDispatcher
import androidx.navigationevent.NavigationEventDispatcherOwner
import androidx.navigationevent.compose.LocalNavigationEventDispatcherOwner
import kotlin.test.Test
import kotlin.test.assertEquals

@OptIn(ExperimentalTestApi::class)
class SystemBackTest {
    /** 가장자리 쓸기는 켜진 것 중 나중에 놓인 곳(창·시트 포함) 하나가 받고, 다 꺼져 있으면 아무 일도 없다. */
    @Test
    fun edgeSwipeGoesToTheTopmostEnabledHandler() = runComposeUiTest {
        val swipes = DirectNavigationEventInput()
        val owner = object : NavigationEventDispatcherOwner {
            override val navigationEventDispatcher = NavigationEventDispatcher().also { it.addInput(swipes) }
        }
        val got = mutableListOf<String>()
        var under by mutableStateOf(false)
        var over by mutableStateOf(false)
        var dialog by mutableStateOf(false)
        var sheet by mutableStateOf(false)
        setContent {
            CompositionLocalProvider(LocalNavigationEventDispatcherOwner provides owner) {
                SystemBack(under) { got += "under" }
                SystemBack(over) { got += "over" }
                if (dialog) PickleDialog({ got += "dialog"; dialog = false }) {}
                PickleTheme { if (sheet) PickleSheet("", { got += "sheet"; sheet = false }) {} }
            }
        }
        fun swipe() {
            waitForIdle()
            // 아이폰 쓸기는 완료 앞에 진행 값이 온다.
            runOnUiThread {
                swipes.backStarted(NavigationEvent())
                swipes.backProgressed(NavigationEvent(progress = 0.5f))
                swipes.backCompleted()
            }
            waitForIdle()
        }
        swipe()
        under = true
        swipe()
        over = true
        swipe()
        over = false
        swipe()
        // 창이 떠 있으면 창이 닫히고, 그다음 쓸기가 화면으로 간다.
        dialog = true
        swipe()
        swipe()
        sheet = true
        swipe()
        assertEquals(listOf("under", "over", "under", "dialog", "under", "sheet"), got)
    }
}
