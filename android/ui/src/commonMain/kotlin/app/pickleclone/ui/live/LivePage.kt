package app.pickleclone.ui.live

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import app.pickleclone.live.LiveCall
import app.pickleclone.protocol.LivePageLoad
import app.pickleclone.protocol.LiveViewEngine

/** 직접 조작 영상을 그리는 플랫폼 웹 뷰 하나. 화면을 잠깐 떠나도 남는다. */
internal interface LivePage {
    @Composable
    fun View(engine: LiveViewEngine, page: LivePageLoad, modifier: Modifier)

    fun call(call: LiveCall, then: () -> Unit = {})

    /** 페이지의 입력 칸에 자판을 붙인다. */
    fun showKeyboard()

    fun hideKeyboard()

    /** 붙여넣기 단추의 이름이 갈린다. */
    val iphone: Boolean get() = false

    fun clipboardText(): String

    fun release()
}

/** [key] 마다 하나를 만든다. 버리는 것은 부른 쪽이 [LivePage.release] 로 한다. */
@Composable
internal expect fun rememberLivePage(key: Any, allowed: (String) -> Boolean): LivePage
