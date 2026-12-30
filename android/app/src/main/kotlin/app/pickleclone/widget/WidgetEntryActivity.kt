package app.pickleclone.widget

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import app.pickleclone.MainActivity
import app.pickleclone.PickleApp
import app.pickleclone.ui.widget.WidgetOpen

internal val WidgetOpen.action: String get() = "app.pickleclone.widget.$name"

/** 위젯에서 누른 것을 프로세스 메모리에 두고 앱을 연다. 통화를 거는 길은 여기뿐이다. */
class WidgetEntryActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // 최근 앱에서 다시 열거나 되살린 것은 지금 누른 것이 아니다.
        val pressed = savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0
        if (pressed) WidgetOpen.entries.firstOrNull { it.action == intent.action }?.let { (application as PickleApp).controller.openFromWidget(it) }
        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        finish()
    }
}
