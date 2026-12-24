package kr.co.sandcorp.pickle

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import kr.co.sandcorp.pickle.designsystem.ButtonKind
import kr.co.sandcorp.pickle.designsystem.FileName
import kr.co.sandcorp.pickle.designsystem.PickleButton
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.ScreenHeader
import kr.co.sandcorp.pickle.designsystem.TopTabs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** 좁은 폭에서 머리 제목·탭·파일 이름: 보통 글씨는 그대로, 큰 글씨는 다 읽힌다. */
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w320dp-h640dp")
class LargeTextTest {
    @get:Rule
    val rule = createComposeRule()

    private val name = "아주 긴 이름의 가을 여행 준비물과 일정 정리 보고서.md"

    private fun show(fontScale: Float) {
        rule.setContent {
            val density = LocalDensity.current.density
            CompositionLocalProvider(LocalDensity provides Density(density, fontScale)) {
                PickleTheme {
                    androidx.compose.foundation.layout.Column {
                        ScreenHeader("가람님 피클", onBack = {}, actions = { PickleButton("그만하기", {}, kind = ButtonKind.TextDanger) })
                        TopTabs(listOf("내가 알려 준 것", "메일·일정에서 알게 된 것"), 0, {})
                        FileName(name, MaterialTheme.typography.titleSmall)
                    }
                }
            }
        }
    }

    @Test
    fun 보통_글씨에서는_머리_제목이_단추와_한_줄이다() {
        show(1f)
        assertTrue(bounds("가람님 피클").right <= bounds("그만하기").left)
    }

    @Test
    fun 큰_글씨에서는_머리_제목이_단추_아래_한_줄에_선다() {
        show(2f)
        assertTrue(bounds("그만하기").bottom <= bounds("가람님 피클").top)
        assertTrue(bounds("가람님 피클").height < 64.dp)
    }

    private fun bounds(text: String) = rule.onNodeWithText(text).getUnclippedBoundsInRoot()

    @Test
    fun 보통_글씨에서는_탭이_나란하고_파일_이름은_한_줄이다() {
        show(1f)
        assertEquals(bounds("내가 알려 준 것").top, bounds("메일·일정에서 알게 된 것").top)
        assertTrue(bounds(name).height < 32.dp)
    }

    @Test
    fun 큰_글씨에서는_탭이_위아래로_놓이고_파일_이름이_줄을_늘린다() {
        show(2f)
        assertTrue(bounds("내가 알려 준 것").bottom <= bounds("메일·일정에서 알게 된 것").top)
        assertTrue(bounds(name).height > 64.dp)
    }
}
