package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import kr.co.sandcorp.pickle.AppController
import kr.co.sandcorp.pickle.Screen

/** 약관 본문이 바뀌면 올린다. 서버는 동의한 판을 그대로 기록한다. */
const val TERMS_VERSION = "2026-12-21"

@Composable
fun PickleRoot(controller: AppController) {
    val screen by controller.screen.collectAsState()
    when (val s = screen) {
        Screen.Loading -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
        is Screen.Invite -> InviteScreen(
            error = s.error,
            busy = s.busy,
            onSubmit = { code -> controller.launch { submitInvite(code) } },
            onHaveAccount = controller::haveAccount,
        )
        is Screen.Login -> LoginScreen(
            error = s.error,
            busy = s.busy,
            onProvider = controller::chooseProvider,
            onBack = controller::backToInvite,
        )
        is Screen.Terms -> TermsScreen(s.error, s.busy) { controller.launch { agreeTerms(TERMS_VERSION) } }
        is Screen.Profile -> ProfileScreen(s.error, s.busy) { name, birth -> controller.launch { saveProfile(name, birth) } }
        is Screen.PickleName -> PickleNameScreen(s.error, s.busy) { name -> controller.launch { namePickle(name) } }
        is Screen.Setting -> SettingScreen(s.pickleName) { controller.launch { signOut() } }
        Screen.Offline -> OfflineScreen { controller.launch { retryConnect() } }
        is Screen.Chat -> ChatScreen(s.pickleName, controller.chat, controller.archive, controller.bundles, chatRequests = controller.chatRequests.collectAsState().value) { controller.launch { signOut() } }
    }
}
