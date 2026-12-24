package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.CardState
import kr.co.sandcorp.pickle.designsystem.StatusCard
import kr.co.sandcorp.pickle.interpreter.BundleFrame
import kr.co.sandcorp.pickle.interpreter.Value

internal fun Value.cardStatus(): String? = ((this as? Value.Obj)?.fields?.get("status") as? Value.Str)?.v

/** 결정할 카드(머리띠)와 끝난 카드(바랜 면)를 가르는 바탕. [status] 는 카드 상태의 `status`. */
@Composable
internal fun BundleCardFrame(
    status: String?,
    band: Int = R.string.card_band_confirm,
    modifier: Modifier = Modifier,
    /** 답은 할 수 있지만 기다리는 카드(꺼진 PC): 머리띠 없이 둔다. */
    quiet: Boolean = false,
    content: @Composable ColumnScope.(BundleFrame) -> Unit,
) {
    val ask = status == "open" || status == "failed"
    val state = when {
        ask && quiet -> CardState.Waiting
        ask -> CardState.Ask
        status == PENDING -> CardState.Waiting
        else -> CardState.Done
    }
    StatusCard(state, modifier, if (ask && !quiet) stringResource(band) else null) { content(BundleFrame(ask)) }
}

/** 답을 보냈지만 아직 확정되지 않은 허락 카드. 번들은 이 상태에서 버튼을 그리지 않는다. */
internal const val PENDING = "pending"
