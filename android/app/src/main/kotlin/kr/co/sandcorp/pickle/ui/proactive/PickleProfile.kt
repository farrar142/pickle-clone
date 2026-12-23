package kr.co.sandcorp.pickle.ui.proactive

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.ui.SubPage

/** 채팅 머리의 피클을 누르면 여는 프로필. */
@Composable
internal fun PickleProfile(pickleName: String, onBack: () -> Unit) {
    var schedules by rememberSaveable { mutableStateOf(false) }
    val featureOn = serverFeatureOn()
    val back = { if (schedules) schedules = false else onBack() }
    BackHandler(onBack = back)
    Surface(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.statusBars), color = MaterialTheme.colorScheme.background) {
        if (schedules) {
            // 목록·자세히·수정의 뒤로 가기는 그 화면이 정한다.
            SchedulesScreen(back)
        } else {
            SubPage(pickleName, back) {
                if (featureOn) {
                    Text(
                        stringResource(R.string.schedules_title),
                        modifier = Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).clickable(role = Role.Button) { schedules = true }
                            .padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                }
            }
        }
    }
}
