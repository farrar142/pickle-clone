package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.vault.CardInput

/** 카드 입력칸의 값. `remember` 로만 든다. */
internal class CardFieldsState {
    var number by mutableStateOf("")
    var expiry by mutableStateOf("")
    var cvc by mutableStateOf("")
    var holder by mutableStateOf("")

    val filled: Boolean get() = number.isNotBlank() && expiry.isNotBlank() && cvc.isNotBlank() && holder.isNotBlank()

    fun input() = CardInput(number, expiry, cvc, holder)

    fun clear() {
        number = ""
        expiry = ""
        cvc = ""
        holder = ""
    }
}

@Composable
internal fun CardFields(state: CardFieldsState, enabled: Boolean) {
    SecureField(state.number, { state.number = it }, stringResource(R.string.vault_card_number), keyboardType = KeyboardType.Number, enabled = enabled)
    SecureField(state.expiry, { state.expiry = it }, stringResource(R.string.vault_card_expiry), keyboardType = KeyboardType.Number, enabled = enabled)
    SecureField(state.cvc, { state.cvc = it }, stringResource(R.string.vault_card_cvc), secret = true, keyboardType = KeyboardType.NumberPassword, enabled = enabled)
    SecureField(state.holder, { state.holder = it }, stringResource(R.string.vault_card_holder), enabled = enabled)
}

@Composable
internal fun AllowPlainRow(checked: Boolean, enabled: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).toggleable(checked, enabled = enabled, role = Role.Checkbox, onValueChange = onChange),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) {
        Checkbox(checked = checked, onCheckedChange = null, enabled = enabled)
        Text(stringResource(R.string.vault_allow_plain), style = MaterialTheme.typography.bodyMedium)
    }
}
