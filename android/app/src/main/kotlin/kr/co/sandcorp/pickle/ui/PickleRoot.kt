package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import kr.co.sandcorp.pickle.AppController
import kr.co.sandcorp.pickle.Screen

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
        is Screen.SignedIn -> Box(Modifier.fillMaxSize(), Alignment.Center) { Text(s.onboardingStep) }
    }
}
