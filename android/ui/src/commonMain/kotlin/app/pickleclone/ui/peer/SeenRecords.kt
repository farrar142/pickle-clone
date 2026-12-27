package app.pickleclone.ui.peer

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue

/** 열어 본 ID 를 두는 이 폰의 저장소. */
internal interface SeenStore {
    fun ids(): Set<String>

    fun save(ids: Set<String>)
}

@Composable
internal expect fun rememberSeenStore(): SeenStore

/** 열어 본 받은 요청·통화 기록의 ID(이 폰에만 둔다). 연락처 탭의 수는 여기 없는 것만 센다. */
internal object SeenRecords {
    private var revision by mutableIntStateOf(0)

    fun unseen(store: SeenStore, ids: List<String>): Int {
        revision // 읽어 두어야 [add] 뒤에 다시 그린다.
        val seen = store.ids()
        return ids.count { it !in seen }
    }

    fun add(store: SeenStore, ids: List<String>) {
        val seen = store.ids()
        if (seen.containsAll(ids)) return
        store.save(seen + ids)
        revision++
    }
}
