package app.pickleclone.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import app.pickleclone.AppController
import app.pickleclone.LoginWays
import app.pickleclone.R
import app.pickleclone.Screen
import app.pickleclone.SignInView
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.signInView

/** 로그인 전의 화면. 서버가 켠 방식에 따라 고른다. `onChangeServer` 는 `self` 빌드에만 있다. */
@Composable
fun SignIn(screen: Screen, controller: AppController, onChangeServer: (() -> Unit)?) {
    val ways by controller.loginWays.collectAsState()
    var useCode by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(Unit) { controller.loadLoginWays() }

    val invite = screen as? Screen.Invite
    val login = screen as? Screen.Login
    val error = invite?.error ?: login?.error
    val busy = invite?.busy == true || login?.busy == true
    val submitCode: (String) -> Unit = { code -> controller.launch { signInWithCode(code) } }

    when (signInView(ways, invite != null, useCode, self = onChangeServer != null)) {
        SignInView.Failed -> Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                LoadFailed(stringResource(R.string.login_ways_failed), { controller.launch { loadLoginWays() } })
                if (onChangeServer != null) PickleButton(stringResource(R.string.self_change_server), onChangeServer, kind = ButtonKind.Text)
            }
        }
        SignInView.CodeOnly -> SelfCodeScreen(error, busy, submitCode, onChangeServer)
        SignInView.Code -> SelfCodeScreen(error, busy, submitCode, onChangeServer = null, onBack = {
            useCode = false
            controller.backToInvite()
        })
        SignInView.Invite -> InviteScreen(
            error = error,
            busy = busy,
            onSubmit = { code -> controller.launch { submitInvite(code) } },
            onHaveAccount = controller::haveAccount,
            linkCode = invite?.code,
            onUseCode = if ((ways as? LoginWays.Known)?.code == true) ({ useCode = true }) else null,
            onChangeServer = onChangeServer,
        )
        SignInView.Login -> LoginScreen(
            error = error,
            busy = busy,
            onProvider = controller::chooseProvider,
            onBack = controller::backToInvite,
            buttons = (ways as? LoginWays.Known)?.buttons,
        )
    }
}
