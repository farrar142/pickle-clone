package app.pickleclone.ui

import org.jetbrains.compose.resources.StringResource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.vault_allow_plain
import app.pickleclone.ui.resources.vault_allow_plain_note
import app.pickleclone.ui.resources.vault_card_cvc
import app.pickleclone.ui.resources.vault_card_cvc_missing
import app.pickleclone.ui.resources.vault_card_cvc_wrong
import app.pickleclone.ui.resources.vault_card_exists
import app.pickleclone.ui.resources.vault_card_expired
import app.pickleclone.ui.resources.vault_card_expiry
import app.pickleclone.ui.resources.vault_card_expiry_missing
import app.pickleclone.ui.resources.vault_card_expiry_wrong
import app.pickleclone.ui.resources.vault_card_holder
import app.pickleclone.ui.resources.vault_card_holder_missing
import app.pickleclone.ui.resources.vault_card_holder_wrong
import app.pickleclone.ui.resources.vault_card_number
import app.pickleclone.ui.resources.vault_card_number_missing
import app.pickleclone.ui.resources.vault_card_number_wrong
import app.pickleclone.ui.resources.vault_card_zip_optional
import app.pickleclone.ui.resources.vault_card_zip_wrong
import app.pickleclone.vault.CardField
import app.pickleclone.vault.CardInput
import app.pickleclone.vault.CardProblem
import app.pickleclone.vault.Vault
import app.pickleclone.vault.VaultError
import org.jetbrains.compose.resources.stringResource

/** 카드 입력칸의 값. `remember` 로만 든다. */
internal class CardFieldsState {
    var number by mutableStateOf("")
    var expiry by mutableStateOf("")
    var cvc by mutableStateOf("")
    var holder by mutableStateOf("")
    var zip by mutableStateOf("")

    /** 「저장」을 한 번 누른 뒤에는 칸의 문제를 보인다. */
    var checked by mutableStateOf(false)

    /** 이미 저장했다고 답이 온 번호와 유효기간. 둘 중 하나를 고치면 말이 사라진다. */
    var existing by mutableStateOf<Pair<String, String>?>(null)

    /** 저장의 답을 칸에 남긴다. */
    fun note(result: VaultError?): VaultError? {
        existing = if (result == VaultError.CardExists) number to expiry else null
        return result
    }

    fun input() = CardInput(number, expiry, cvc, holder, zip)

    fun clear() {
        number = ""
        expiry = ""
        cvc = ""
        holder = ""
        zip = ""
        checked = false
    }
}

@Composable
internal fun CardFields(state: CardFieldsState, vault: Vault, enabled: Boolean) {
    val problems = if (state.checked) vault.cardProblems(state.input()) else emptyMap()

    @Composable
    fun error(field: CardField) = problems[field]?.let { stringResource(message(field, it)) }

    SecureField(state.number, { state.number = it }, stringResource(Res.string.vault_card_number), keyboardType = KeyboardType.Number, shownAs = CARD_NUMBER_GROUPS, enabled = enabled, error = error(CardField.NUMBER) ?: if (state.existing == state.number to state.expiry) stringResource(Res.string.vault_card_exists) else null)
    SecureField(state.expiry, { state.expiry = it }, stringResource(Res.string.vault_card_expiry), keyboardType = KeyboardType.Number, shownAs = CARD_EXPIRY_GROUPS, enabled = enabled, error = error(CardField.EXPIRY))
    SecureField(state.cvc, { state.cvc = it }, stringResource(Res.string.vault_card_cvc), secret = true, keyboardType = KeyboardType.NumberPassword, enabled = enabled, error = error(CardField.CVC))
    SecureField(state.holder, { state.holder = it }, stringResource(Res.string.vault_card_holder), enabled = enabled, error = error(CardField.HOLDER))
    SecureField(state.zip, { state.zip = it }, stringResource(Res.string.vault_card_zip_optional), enabled = enabled, error = error(CardField.ZIP))
}

private fun message(field: CardField, problem: CardProblem): StringResource = when (field) {
    CardField.NUMBER -> if (problem == CardProblem.MISSING) Res.string.vault_card_number_missing else Res.string.vault_card_number_wrong
    CardField.EXPIRY -> when (problem) {
        CardProblem.MISSING -> Res.string.vault_card_expiry_missing
        CardProblem.WRONG -> Res.string.vault_card_expiry_wrong
        CardProblem.EXPIRED -> Res.string.vault_card_expired
    }
    CardField.CVC -> if (problem == CardProblem.MISSING) Res.string.vault_card_cvc_missing else Res.string.vault_card_cvc_wrong
    CardField.HOLDER -> if (problem == CardProblem.MISSING) Res.string.vault_card_holder_missing else Res.string.vault_card_holder_wrong
    CardField.ZIP -> Res.string.vault_card_zip_wrong
}

@Composable
internal fun AllowPlainRow(checked: Boolean, enabled: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).toggleable(checked, enabled = enabled, role = Role.Checkbox, onValueChange = onChange),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) {
        Checkbox(checked = checked, onCheckedChange = null, enabled = enabled)
        Column(Modifier.weight(1f)) {
            Text(stringResource(Res.string.vault_allow_plain), style = MaterialTheme.typography.bodyMedium)
            Text(stringResource(Res.string.vault_allow_plain_note), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
