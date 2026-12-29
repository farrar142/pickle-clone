package app.pickleclone.ui.peer

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.CardState
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.StatusCard
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.Value
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.PhonebookEntry
import app.pickleclone.ui.proactive.ProactiveCard
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.connect_retry
import app.pickleclone.ui.resources.phonebook_failed
import app.pickleclone.ui.resources.phonebook_from_device
import app.pickleclone.ui.resources.phonebook_gone
import app.pickleclone.ui.resources.phonebook_home
import app.pickleclone.ui.resources.phonebook_manual
import app.pickleclone.ui.resources.phonebook_mobile
import app.pickleclone.ui.resources.phonebook_work
import org.jetbrains.compose.resources.stringResource

/** `phone-numbers-card`: 번호 카드(명세 15 §6.3). 카드에는 사람의 식별자만 있고 이름과 번호는 서버에서 받는다. */
@Composable
internal fun PhoneNumbersCard(card: ProactiveCard) {
    val fields = (card.state as? Value.Obj)?.fields.orEmpty()
    val title = (fields["title"] as? Value.Str)?.v.orEmpty()
    val ids = (fields["entryIds"] as? Value.Arr)?.items.orEmpty().mapNotNull { (it as? Value.Str)?.v }
    val service = LocalContacts.current?.phonebook?.service
    var answer by remember(ids) { mutableStateOf<ApiResult<List<PhonebookEntry>>?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(service, ids, attempt) { answer = service?.entries(ids) }
    StatusCard(CardState.Done) {
        Text(title, style = MaterialTheme.typography.titleMedium)
        when (val got = answer) {
            null -> Unit
            is ApiResult.Ok -> if (got.value.isEmpty()) {
                Text(stringResource(Res.string.phonebook_gone), style = MaterialTheme.typography.bodyMedium)
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
                    got.value.forEach { PersonNumbers(it) }
                }
            }
            else -> {
                Text(stringResource(Res.string.phonebook_failed), style = MaterialTheme.typography.bodyMedium)
                PickleButton(stringResource(Res.string.connect_retry), { answer = null; attempt++ }, kind = ButtonKind.Outline)
            }
        }
    }
}

@Composable
private fun PersonNumbers(entry: PhonebookEntry) {
    Column {
        Text(entry.name, style = MaterialTheme.typography.bodyLarge)
        entry.numbers.forEach { n ->
            val label = when (n.label) {
                "work" -> Res.string.phonebook_work
                "home" -> Res.string.phonebook_home
                else -> Res.string.phonebook_mobile
            }
            Text("${stringResource(label)} ${n.number}", style = MaterialTheme.typography.bodyLarge)
        }
        Text(
            stringResource(if (entry.manual) Res.string.phonebook_manual else Res.string.phonebook_from_device),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}
