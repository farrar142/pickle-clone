package kr.co.sandcorp.pickle.ui.peer

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue

/** 열어 본 받은 요청·통화 기록의 ID(이 폰에만 둔다). 연락처 탭의 수는 여기 없는 것만 센다. */
internal object SeenRecords {
    private const val IDS = "ids"
    private var revision by mutableIntStateOf(0)

    private fun prefs(context: Context) = context.getSharedPreferences("pickle_seen", Context.MODE_PRIVATE)

    fun unseen(context: Context, ids: List<String>): Int {
        revision // 읽어 두어야 [add] 뒤에 다시 그린다.
        val seen = prefs(context).getStringSet(IDS, emptySet()).orEmpty()
        return ids.count { it !in seen }
    }

    fun add(context: Context, ids: List<String>) {
        val seen = prefs(context).getStringSet(IDS, emptySet()).orEmpty()
        if (seen.containsAll(ids)) return
        prefs(context).edit().putStringSet(IDS, seen + ids).apply()
        revision++
    }
}
