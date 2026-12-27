package app.pickleclone.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import app.pickleclone.AppController
import app.pickleclone.Screen
import app.pickleclone.designsystem.Progress
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.sign_out
import org.jetbrains.compose.resources.stringResource

private const val TERMS_VERSION = "2026-12-21"

/** 아이폰의 루트. 대화 화면이 `commonMain` 에 오기 전까지 그 자리는 피클 이름과 로그아웃뿐이다. */
@Composable
internal fun IosRoot(controller: AppController) {
    val screen by controller.screen.collectAsState()
    when (val s = screen) {
        Screen.Loading -> Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Box(contentAlignment = Alignment.Center) { Progress() }
        }
        is Screen.Invite, is Screen.Login, is Screen.Email -> {
            val ways by controller.loginWays.collectAsState()
            SignIn(s, ways, remember(controller) { controller.signInActions() })
        }
        is Screen.Terms -> TermsScreen(s.error, s.busy) { controller.launch { agreeTerms(TERMS_VERSION) } }
        is Screen.Profile -> ProfileScreen(s.error, s.busy) { name, birth -> controller.launch { saveProfile(name, birth) } }
        is Screen.PickleName -> PickleNameScreen(s.error, s.busy) { name -> controller.launch { namePickle(name) } }
        is Screen.Setting -> SettingScreen(s.pickleName) { controller.launch { signOut() } }
        Screen.Offline -> OfflineScreen { controller.launch { retryConnect() } }
        is Screen.Chat -> Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            CenteredState(s.pickleName ?: appName(), Modifier.safeDrawingPadding(), action = stringResource(Res.string.sign_out)) {
                controller.launch { signOut(Screen.Login(inviteToken = null)) }
            }
        }
    }
}

private fun AppController.signInActions() = SignInActions(
    loadLoginWays = { loadLoginWays() },
    retryLoginWays = { launch { loadLoginWays() } },
    sendCode = { reset, email ->
        launch {
            when {
                reset && email != null -> sendResetCode(email)
                reset -> sendResetCode()
                email != null -> sendSignupCode(email)
                else -> sendSignupCode()
            }
        }
    },
    submitCode = { code, recovery -> launch { submitCode(code, recovery = recovery) } },
    choosePassword = { password -> launch { choosePassword(password) } },
    resetPassword = { code, password, recovery -> launch { resetPassword(code, password, recovery) } },
    recoverySaved = { launch { recoverySaved() } },
    leaveEmail = ::leaveEmail,
    submitInvite = { code -> launch { submitInvite(code) } },
    haveAccount = ::haveAccount,
    passwordLogin = { email, password -> launch { passwordLogin(email, password) } },
    startReset = ::startReset,
    startSignup = ::startSignup,
    chooseProvider = ::chooseProvider,
    backToInvite = ::backToInvite,
)
