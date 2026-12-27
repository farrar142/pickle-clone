package app.pickleclone.interpreter

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.window.ComposeUIViewController
import app.pickleclone.designsystem.PickleTheme
import platform.UIKit.UIViewController

private const val SAMPLE_CARD = """
{"schema": 1, "name": "sample-card", "version": 1, "root": {"type": "Card", "children": [
  {"type": "Row", "spacing": 8, "children": [{"type": "Icon", "emoji": "🛒"}, {"type": "Text", "text": "쿠키 세트 주문", "style": "title"}]},
  {"type": "Row", "spacing": 8, "children": [{"type": "Text", "text": "수량", "style": "caption"}, {"type": "Text", "text": "2개"}]},
  {"type": "Row", "spacing": 8, "children": [{"type": "Text", "text": "합계", "style": "caption"}, {"type": "Text", "text": "12,000원"}]}
]}}
"""

/** iosApp 이 띄우는 화면: 고정 카드 한 장. */
fun SampleCardViewController(): UIViewController = ComposeUIViewController {
    val bundle = checkNotNull(parseBundle(SAMPLE_CARD))
    PickleTheme {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Box(Modifier.safeDrawingPadding().padding(PickleTheme.spacing.lg)) {
                BundleView(bundle, Value.Obj(emptyMap()), now = "2026-12-21T04:00:00.000Z", onAction = {})
            }
        }
    }
}
