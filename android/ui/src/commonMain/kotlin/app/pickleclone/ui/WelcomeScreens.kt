package app.pickleclone.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.pickleclone.AppController
import app.pickleclone.Screen
import app.pickleclone.WelcomeStep
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleDisc
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.ui.look.LocalLookEditor
import app.pickleclone.ui.look.LookEditor
import app.pickleclone.ui.peer.ContactsUi
import app.pickleclone.ui.peer.PhonebookPage
import app.pickleclone.ui.peer.PhonebookUi
import app.pickleclone.ui.peer.rememberPhonebook
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.pickle_edit
import app.pickleclone.ui.resources.next
import androidx.compose.foundation.layout.systemBarsPadding
import app.pickleclone.ui.resources.welcome_contacts_title
import app.pickleclone.ui.resources.welcome_inviter
import app.pickleclone.ui.resources.welcome_intro_failed
import app.pickleclone.ui.resources.welcome_intro_hint
import app.pickleclone.ui.resources.welcome_intro_save
import app.pickleclone.ui.resources.welcome_intro_title
import app.pickleclone.ui.resources.welcome_skip
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/** 피클 이름 뒤의 단계들(명세 21 §16.28). */
@Composable
internal fun WelcomeScreen(controller: AppController, s: Screen.Welcome, contacts: ContactsUi?, keepAccess: suspend () -> Unit) {
    val done = { controller.launch { welcomeDone(s.step) } }
    when (s.step) {
        WelcomeStep.Look -> {
            val editor = LocalLookEditor.current ?: return
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                Column(Modifier.fillMaxSize().systemBarsPadding()) {
                    Box(Modifier.weight(1f)) { LookEditor(editor, deviceRegion(), stringResource(Res.string.pickle_edit), onBack = done) }
                    PickleButton(stringResource(Res.string.welcome_skip), done, Modifier.fillMaxWidth(), ButtonKind.Text)
                }
            }
        }
        WelcomeStep.Intro -> IntroStep(controller, done)
        WelcomeStep.Inviter -> IntroScreen(dock = { PickleButton(stringResource(Res.string.next), done, Modifier.fillMaxWidth()) }) {
            PickleDisc(PickleTheme.sizes.pickleIntro)
            Text(stringResource(Res.string.welcome_inviter, s.inviter.orEmpty()), style = MaterialTheme.typography.headlineMedium)
        }
        WelcomeStep.Contacts -> {
            val phonebook = contacts?.phonebook
            if (phonebook == null) {
                LaunchedEffect(Unit) { done() }
            } else {
                CompositionLocalProvider(LocalProactive provides ProactiveUi(server = controller.proactive, keepAccess = keepAccess)) {
                    ContactsStep(phonebook, done)
                }
            }
        }
    }
}

@Composable
private fun IntroStep(controller: AppController, done: () -> Unit) {
    var bio by rememberSaveable { mutableStateOf("") }
    var saving by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    IntroScreen(
        center = false,
        dock = {
            PickleButton(
                stringResource(Res.string.welcome_intro_save),
                {
                    saving = true
                    failed = false
                    scope.launch {
                        if (controller.saveIntro(bio)) done() else failed = true
                        saving = false
                    }
                },
                Modifier.fillMaxWidth(),
                enabled = !saving && bio.isNotBlank(),
            )
            PickleButton(stringResource(Res.string.welcome_skip), done, Modifier.fillMaxWidth(), ButtonKind.Text)
        },
    ) {
        Text(stringResource(Res.string.welcome_intro_title), style = MaterialTheme.typography.headlineMedium)
        PickleField(bio, { bio = it.take(INTRO_MAX) }, stringResource(Res.string.welcome_intro_hint), singleLine = false)
        if (failed) ErrorBox(stringResource(Res.string.welcome_intro_failed))
    }
}

/** 서버의 소개 길이 한도. */
private const val INTRO_MAX = 300

/** 연락처 접근. 허락하지 않아도 넘어간다. */
@Composable
private fun ContactsStep(phonebook: PhonebookUi, done: () -> Unit) {
    val book = rememberPhonebook(phonebook)
    IntroFrame(dock = { PickleButton(stringResource(Res.string.next), done, Modifier.fillMaxWidth(), ButtonKind.Outline) }) {
        Text(stringResource(Res.string.welcome_contacts_title), style = MaterialTheme.typography.headlineMedium, modifier = Modifier.fillMaxWidth())
        Box(Modifier.weight(1f)) { PhonebookPage(phonebook, book) }
    }
}
