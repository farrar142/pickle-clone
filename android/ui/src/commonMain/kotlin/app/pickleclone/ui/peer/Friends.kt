package app.pickleclone.ui.peer

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.InitialAvatar
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.Contact
import app.pickleclone.protocol.FriendBirthday
import app.pickleclone.protocol.FriendSuggestion
import app.pickleclone.ui.monthDay
import app.pickleclone.ui.resources.*
import kotlinx.coroutines.launch
import kotlin.time.Clock
import kotlinx.datetime.LocalDate
import kotlinx.datetime.plus
import kotlinx.datetime.DateTimeUnit
import kotlinx.datetime.TimeZone
import kotlinx.datetime.toLocalDateTime
import org.jetbrains.compose.resources.stringResource

@Composable
private fun FriendActions(content: @Composable () -> Unit) {
    FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal),
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
    ) { content() }
}

/** 방금 수락한 친구. 그 자리에서 이어 부탁하거나 걸어 온 대화에 답한다(명세 21 §16.16). */
@Composable
internal fun NewFriendRow(ui: ContactsUi, friend: Contact, onContact: (String) -> Unit, onErrand: ((String) -> Unit)?) {
    val errand = rememberLoad(friend.id) { ui.service.errands(friend.id) }.value?.firstOrNull()
    val guard = LocalLeaveGuard.current
    Column(Modifier.fillMaxWidth().padding(vertical = PickleTheme.spacing.sm)) {
        ListRow(stringResource(Res.string.friend_now, friend.shownName), onClick = { onContact(friend.id) }, leading = { InitialAvatar(friend.shownName, look = friend.look) })
        FriendActions {
            LocalAskPickle.current?.let { ask ->
                val message = stringResource(Res.string.ask_contact_message, friend.shownName)
                PickleButton(stringResource(Res.string.ask_contact, ask.pickleName), { guard.tryLeave { ask.send(message) } }, kind = ButtonKind.Outline)
            }
            if (errand != null && onErrand != null) PickleButton(stringResource(Res.string.friend_open_talk), { onErrand(errand.id) }, kind = ButtonKind.Text)
        }
    }
}

/** 추천 친구 한 사람: 넣거나 넘긴다. */
@Composable
internal fun SuggestionRow(ui: ContactsUi, person: FriendSuggestion, reload: () -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    fun act(call: suspend () -> ApiResult<Unit>) {
        busy = true
        failed = false
        scope.launch {
            val result = call()
            // 그새 추천에서 빠졌으면(404) 다시 읽어 지운다.
            if (result is ApiResult.Ok || (result is ApiResult.Failure && result.status == 404)) reload() else failed = true
            busy = false
        }
    }
    Column(Modifier.fillMaxWidth().padding(vertical = PickleTheme.spacing.sm)) {
        ListRow(person.name, detail = stringResource(Res.string.friend_mutual, person.mutual), leading = { InitialAvatar(person.name, look = person.look) })
        FriendActions {
            PickleButton(stringResource(Res.string.friend_add), { act { ui.service.addSuggestion(person.id) } }, kind = ButtonKind.Outline, enabled = !busy)
            PickleButton(stringResource(Res.string.friend_skip), { act { ui.service.dismissSuggestion(person.id) } }, kind = ButtonKind.Text, enabled = !busy)
        }
        if (failed) ErrorBox(stringResource(Res.string.error_save_failed), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal))
    }
}

/** 친구 생일 목록. 서버가 가까운 것부터 준다. */
@Composable
internal fun BirthdaysPage(ui: ContactsUi, onContact: (String) -> Unit) {
    val loader = rememberLoad<List<FriendBirthday>>(Unit) { ui.service.birthdays() }
    val today = Clock.System.now().toLocalDateTime(TimeZone.currentSystemDefault()).date
    LoadContent(loader, Res.string.list_failed) { items ->
        LazyColumn(Modifier.fillMaxSize()) {
            items(items, key = { it.contactId }) { b ->
                // 2월 29일이 있게 윤년으로 적는다.
                // 평년에는 2월 28일이 2월 29일생의 오늘이다(알림과 같다).
                val leapEve = b.month == 2 && b.day == 29 && today.day == 28 && today.plus(1, DateTimeUnit.DAY).month.ordinal == 2
                val isToday = leapEve || (b.month == today.month.ordinal + 1 && b.day == today.day)
                val date = if (isToday) stringResource(Res.string.friend_birthday_today) else LocalDate(2000, b.month, b.day).monthDay()
                ListRow(b.name, detail = date, onClick = { onContact(b.contactId) }, leading = { InitialAvatar(b.name) })
            }
        }
    }
}

/** 빈 연락처에서 보이는 「친구가 되면」. */
@Composable
internal fun FriendBenefits() {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.xl),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) {
        Text(stringResource(Res.string.benefit_title), style = MaterialTheme.typography.titleMedium)
        for (line in listOf(Res.string.benefit_ask, Res.string.benefit_schedule, Res.string.benefit_birthday)) {
            Text(stringResource(line), textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
