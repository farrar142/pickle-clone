package kr.co.sandcorp.pickle.ui.proactive

import androidx.compose.runtime.Composable
import kr.co.sandcorp.pickle.R

internal const val SCHEDULES_READY = false

/** 「예약한 작업」(#480). */
@Composable
internal fun SchedulesScreen() {
    ProactiveEmpty(R.string.schedules_empty)
}
