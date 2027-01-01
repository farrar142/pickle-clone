package app.pickleclone.ui.basics

import app.pickleclone.ui.BirthLockConfirm
import app.pickleclone.ui.deviceRegion
import app.pickleclone.ui.resources.save_unknown
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.ui.resources.account_share_profile_link
import app.pickleclone.ui.peer.rememberShareOut
import app.pickleclone.protocol.ContactLink
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import app.pickleclone.designsystem.Chevron
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.AccountPatch
import app.pickleclone.protocol.ApiResult
import app.pickleclone.ui.AccountSave
import app.pickleclone.ui.AccountValues
import app.pickleclone.ui.BirthDateInput
import app.pickleclone.ui.BirthPartField
import app.pickleclone.ui.LocalAccountProfile
import app.pickleclone.ui.LocalFeedbackEmail
import app.pickleclone.ui.feedbackUri
import app.pickleclone.ui.peer.LocalContacts
import app.pickleclone.ui.nameOrder
import app.pickleclone.ui.regionCodes
import app.pickleclone.ui.uiLanguage
import app.pickleclone.ui.regionName
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.account_birth_date
import app.pickleclone.ui.resources.account_birth_locked
import app.pickleclone.ui.resources.account_birth_locked_report
import app.pickleclone.ui.resources.account_birth_mail_subject
import app.pickleclone.ui.resources.account_country
import app.pickleclone.ui.resources.account_country_search
import app.pickleclone.ui.resources.account_id_taken
import app.pickleclone.ui.resources.account_name
import app.pickleclone.ui.resources.account_pickle_id
import app.pickleclone.ui.resources.account_pickle_id_hint
import app.pickleclone.ui.resources.account_pickle_id_warning
import app.pickleclone.ui.resources.account_save
import app.pickleclone.ui.resources.account_save_failed
import app.pickleclone.ui.resources.account_unset
import app.pickleclone.ui.resources.error_birth_invalid
import app.pickleclone.ui.resources.error_birth_future
import app.pickleclone.ui.BirthIssue
import app.pickleclone.ui.resources.error_offensive
import app.pickleclone.ui.resources.error_underage
import app.pickleclone.ui.resources.pickle_profile_name
import app.pickleclone.ui.resources.profile_birth_day
import app.pickleclone.ui.resources.profile_birth_month
import app.pickleclone.ui.resources.profile_birth_year
import kotlin.time.Clock
import kotlinx.coroutines.launch
import kotlinx.datetime.TimeZone
import kotlinx.datetime.todayIn
import org.jetbrains.compose.resources.stringResource

/** 계정·프로필에서 바꾸는 값. */
internal enum class AccountField { Name, PickleId, BirthDate, Country, PickleName }

@Composable
internal fun accountFieldTitle(field: String): String = stringResource(
    when (AccountField.valueOf(field)) {
        AccountField.Name -> Res.string.account_name
        AccountField.PickleId -> Res.string.account_pickle_id
        AccountField.BirthDate -> Res.string.account_birth_date
        AccountField.Country -> Res.string.account_country
        AccountField.PickleName -> Res.string.pickle_profile_name
    },
)

/** 내 피클 ID. 연락처를 켜지 않았으면 null. */
@Composable
private fun rememberPickleId(): String? {
    val contacts = LocalContacts.current
    val id by produceState<String?>(null, contacts) { value = (contacts?.service?.myId() as? ApiResult.Ok)?.value }
    return id
}

/** 「계정」의 값 줄. 누르면 `onEdit` 에 [AccountField] 의 이름을 준다. */
@Composable
internal fun AccountRows(onReport: (() -> Unit)? = null, onEdit: (String) -> Unit) {
    val account = LocalAccountProfile.current ?: return
    val values = produceState<AccountValues?>(null, account) { value = account.load() }.value ?: return
    val id = rememberPickleId()
    val unset = stringResource(Res.string.account_unset)

    @Composable
    fun row(field: AccountField, value: String?, editable: Boolean = true) = ListRow(
        accountFieldTitle(field.name),
        detail = value ?: unset,
        onClick = if (editable) ({ onEdit(field.name) }) else null,
        trailing = if (editable) ({ Chevron() }) else null,
    )
    row(AccountField.Name, values.name)
    if (id != null) {
        row(AccountField.PickleId, id)
        ProfileLinkShare(id)
    }
    row(AccountField.BirthDate, values.birthDate, editable = !values.birthLocked)
    row(AccountField.Country, values.country?.let(::regionName), editable = !values.birthLocked)
    if (values.birthLocked) {
        // 고쳐 달라는 요청은 피클 ID 를 붙여 메일로 받고, 메일 주소가 없으면 의견 보내기로 받는다.
        val email = LocalFeedbackEmail.current
        val uris = LocalUriHandler.current
        val subject = stringResource(Res.string.account_birth_mail_subject)
        val pickleIdLabel = stringResource(Res.string.account_pickle_id)
        ListRow(
            stringResource(if (email != null) Res.string.account_birth_locked else Res.string.account_birth_locked_report),
            onClick = if (email != null) ({ runCatching { uris.openUri(feedbackUri(email, subject, id?.let { "$pickleIdLabel: $it" })) }; Unit }) else onReport,
        )
    }
}

/** 값 하나를 고친다. 저장하면 `onDone`, 못 하면 적은 값을 남긴다. */
@Composable
internal fun AccountEditor(field: String, onDone: () -> Unit) {
    val account = LocalAccountProfile.current ?: return
    val values = produceState<AccountValues?>(null, account) { value = account.load() }.value
    if (values == null) {
        Progress()
        return
    }
    val scope = rememberCoroutineScope()
    var failed by remember { mutableStateOf<AccountSave.Failed?>(null) }
    var busy by remember { mutableStateOf(false) }
    val save: (AccountPatch) -> Unit = { patch ->
        busy = true
        scope.launch {
            when (val r = account.save(patch)) {
                AccountSave.Saved -> onDone()
                is AccountSave.Failed -> {
                    failed = r
                    busy = false
                }
            }
        }
    }
    Column(Modifier.fillMaxSize().padding(horizontal = PickleTheme.spacing.screenHorizontal), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
        failed?.let { ErrorBox(failureText(it)) }
        when (AccountField.valueOf(field)) {
            AccountField.Name -> TextEditor(values.name.orEmpty(), Res.string.account_name, 40, busy) { save(AccountPatch(name = it)) }
            AccountField.PickleName -> TextEditor(values.pickleName.orEmpty(), Res.string.pickle_profile_name, 40, busy) { save(AccountPatch(pickleName = it)) }
            AccountField.PickleId -> IdEditor(rememberPickleId(), busy) { save(AccountPatch(pickleId = it)) }
            AccountField.BirthDate -> BirthEditor(values.birthDate, values.country ?: deviceRegion(), busy) { save(AccountPatch(birthDate = it)) }
            AccountField.Country -> CountryEditor(values.country, busy) { save(AccountPatch(country = it)) }
        }
    }
}

@Composable
private fun failureText(f: AccountSave.Failed): String = when {
    f.unknown -> stringResource(Res.string.save_unknown)
    f.code == "underage" && f.minAge != null -> stringResource(Res.string.error_underage, f.minAge)
    f.code == "offensive" -> stringResource(Res.string.error_offensive)
    f.code == "id_taken" -> stringResource(Res.string.account_id_taken)
    f.code == "birth_locked" -> stringResource(Res.string.account_birth_locked)
    else -> stringResource(Res.string.account_save_failed)
}

@Composable
private fun SaveButton(enabled: Boolean, onClick: () -> Unit) {
    PickleButton(stringResource(Res.string.account_save), onClick, Modifier.fillMaxWidth(), enabled = enabled)
}

@Composable
private fun TextEditor(initial: String, label: org.jetbrains.compose.resources.StringResource, max: Int, busy: Boolean, onSave: (String) -> Unit) {
    var text by rememberSaveable { mutableStateOf(initial) }
    PickleField(text, { text = it.filterNot { c -> c == '\n' }.take(max) }, stringResource(label))
    SaveButton(!busy && text.isNotBlank() && text.trim() != initial) { onSave(text.trim()) }
}

@Composable
private fun IdEditor(current: String?, busy: Boolean, onSave: (String) -> Unit) {
    var text by rememberSaveable { mutableStateOf("") }
    // 서버가 뽑은 ID 는 대문자라 고쳐 쓰지 않고 새로 적는다.
    LaunchedEffect(current) { if (text.isEmpty() && current != null && current == current.lowercase()) text = current }
    PickleField(
        text,
        { text = it.lowercase().filter { c -> c in 'a'..'z' || c in '0'..'9' || c == '_' }.take(20) },
        stringResource(Res.string.account_pickle_id),
        help = stringResource(Res.string.account_pickle_id_hint),
    )
    Text(stringResource(Res.string.account_pickle_id_warning), style = MaterialTheme.typography.bodyMedium)
    SaveButton(!busy && text.length >= 3 && text != current) { onSave(text) }
}

@Composable
private fun BirthEditor(initial: String?, country: String?, busy: Boolean, onSave: (String) -> Unit) {
    val parts = initial?.split('-')?.takeIf { it.size == 3 }
    var year by rememberSaveable { mutableStateOf(parts?.get(0).orEmpty()) }
    var month by rememberSaveable { mutableStateOf(parts?.get(1).orEmpty()) }
    var day by rememberSaveable { mutableStateOf(parts?.get(2).orEmpty()) }
    val today = remember { Clock.System.todayIn(TimeZone.currentSystemDefault()) }
    val iso = BirthDateInput.isoOrNull(year, month, day, today)
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        BirthPartField(year, Res.string.profile_birth_year, BirthDateInput.YEAR_LENGTH, Modifier.weight(2f)) { year = it }
        BirthPartField(month, Res.string.profile_birth_month, BirthDateInput.PART_LENGTH, Modifier.weight(1f)) { month = it }
        BirthPartField(day, Res.string.profile_birth_day, BirthDateInput.PART_LENGTH, Modifier.weight(1f)) { day = it }
    }
    BirthDateInput.issue(year, month, day, today)?.let {
        ErrorBox(stringResource(if (it == BirthIssue.Future) Res.string.error_birth_future else Res.string.error_birth_invalid))
    }
    var confirming by rememberSaveable { mutableStateOf(false) }
    if (confirming && iso != null) {
        BirthLockConfirm(iso, onConfirm = {
            confirming = false
            onSave(iso)
        }, onDismiss = { confirming = false })
    }
    SaveButton(!busy && iso != null && iso != initial) { iso?.let { if (BirthDateInput.locks(it, country, today)) confirming = true else onSave(it) } }
}

@Composable
private fun CountryEditor(current: String?, busy: Boolean, onSave: (String) -> Unit) {
    var query by rememberSaveable { mutableStateOf("") }
    val all = remember(uiLanguage) { regionCodes().map { it to regionName(it) }.sortedWith(compareBy(nameOrder()) { it.second }) }
    PickleField(query, { query = it }, stringResource(Res.string.account_country_search))
    LazyColumn(Modifier.fillMaxSize()) {
        items(all.filter { (code, name) -> name.contains(query.trim(), ignoreCase = true) || code.equals(query.trim(), ignoreCase = true) }, key = { it.first }) { (code, name) ->
            ListRow(name, onClick = { if (!busy && code != current) onSave(code) }, trailing = { RadioButton(selected = code == current, onClick = null) })
        }
    }
}

@Composable
private fun ProfileLinkShare(id: String) {
    val base = LocalContacts.current?.serverBaseUrl ?: return
    val out = rememberShareOut()
    PickleButton(stringResource(Res.string.account_share_profile_link), { out.share(ContactLink.of(base, id)) }, kind = ButtonKind.Text)
}
