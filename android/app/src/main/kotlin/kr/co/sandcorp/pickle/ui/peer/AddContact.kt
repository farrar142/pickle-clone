package kr.co.sandcorp.pickle.ui.peer

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.QrDark
import kr.co.sandcorp.pickle.designsystem.QrLight
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.ContactLink

private val BARE_ID = Regex("[A-Za-z0-9]{1,32}")

/** 「추가」: 내 ID·QR·링크와 상대 ID 넣기. */
@Composable
internal fun AddContact(ui: ContactsUi, onInvite: () -> Unit, onFound: (String) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val mine = rememberLoad<String>(Unit) { ui.service.myId() }
    var rotated by rememberSaveable { mutableStateOf<String?>(null) }
    var input by rememberSaveable { mutableStateOf("") }
    var confirming by rememberSaveable { mutableStateOf(false) }
    var error by remember { mutableStateOf<Int?>(null) }
    val submit = { input.trim().takeIf { it.isNotEmpty() }?.let(onFound) ?: Unit }
    Column(
        Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(PickleTheme.spacing.screenHorizontal),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        val id = rotated ?: mine.value
        if (id != null) {
            val link = ContactLink.of(ui.serverBaseUrl, id)
            Note(stringResource(R.string.contact_my_id))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(id, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface)
                TextButton(onClick = { copy(context, id) }) { Text(stringResource(R.string.contact_copy)) }
            }
            QrImage(link, stringResource(R.string.contact_my_qr))
            Button(onClick = { share(context, link) }, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.contact_share_link)) }
        } else if (mine.state is Load.Failed || mine.state is Load.Missing) {
            ErrorText(stringResource(R.string.contact_id_failed))
            TextButton(onClick = mine.reload) { Text(stringResource(R.string.connect_retry)) }
        }
        OutlinedButton(
            onClick = {
                scope.launch {
                    error = null
                    val read = try {
                        ui.scanner.scan() ?: return@launch
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        error = R.string.contact_scan_failed
                        return@launch
                    }
                    val found = ContactLink.parse(read, ui.serverBaseUrl) ?: read.takeIf(BARE_ID::matches)
                    if (found != null) onFound(found) else error = R.string.contact_not_found
                }
            },
            modifier = Modifier.fillMaxWidth(),
        ) { Text(stringResource(R.string.contact_scan)) }
        OutlinedTextField(
            value = input,
            onValueChange = { input = it },
            label = { Text(stringResource(R.string.contact_their_id)) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { submit() }),
            modifier = Modifier.fillMaxWidth(),
        )
        Button(onClick = { submit() }, enabled = input.isNotBlank(), modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.confirm)) }
        error?.let { ErrorText(stringResource(it)) }
        OutlinedButton(onClick = onInvite, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.invite_link_create)) }
        if (id != null) TextButton(onClick = { confirming = true }) { Text(stringResource(R.string.contact_rotate)) }
    }
    if (confirming) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text(stringResource(R.string.contact_rotate)) },
            text = { Text(stringResource(R.string.contact_rotate_warning)) },
            confirmButton = {
                TextButton(onClick = {
                    confirming = false
                    scope.launch {
                        val r = ui.service.rotateId()
                        if (r is ApiResult.Ok) rotated = r.value
                        error = if (r is ApiResult.Ok) null else R.string.error_save_failed
                    }
                }) { Text(stringResource(R.string.confirm)) }
            },
            dismissButton = { TextButton(onClick = { confirming = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

/** 「추가 확인」. */
@Composable
internal fun ConfirmContact(ui: ContactsUi, contactId: String, onAdded: () -> Unit) {
    val scope = rememberCoroutineScope()
    val found = rememberLoad(contactId) { ui.service.lookup(contactId) }
    val contacts = rememberLoad(Unit) { ui.service.contacts() }
    var adding by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    // 400 `self_contact`: 내 ID 를 넣었다.
    val failedText = if ((found.state as? Load.Failed)?.status == 400) R.string.contact_self else R.string.contact_lookup_failed
    LoadContent(found, failedText, missing = R.string.contact_not_found) { person ->
        Column(
            Modifier.fillMaxSize().padding(PickleTheme.spacing.screenHorizontal),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md, Alignment.CenterVertically),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(person.pickleName, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface)
            Text(person.ownerName, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
            // 같은 별명이 이미 있으면 ID 끝 4자로 가른다(명세 §7).
            if (contacts.value?.contacts.orEmpty().any { it.alias == person.pickleName || it.alias == person.ownerName }) {
                Note(stringResource(R.string.contact_same_alias, contactId.filter(Char::isLetterOrDigit).takeLast(4).uppercase()))
            }
            Button(
                onClick = {
                    adding = true
                    failed = false
                    scope.launch {
                        if (ui.service.add(contactId) is ApiResult.Ok) onAdded() else failed = true
                        adding = false
                    }
                },
                enabled = !adding,
                modifier = Modifier.fillMaxWidth(),
            ) { Text(stringResource(R.string.contact_add)) }
            if (failed) ErrorText(stringResource(R.string.contact_add_failed))
        }
    }
}

/** 테마와 무관하게 흰 바탕에 검은 점이다(읽히려면). */
@Composable
private fun QrImage(value: String, label: String) {
    val matrix = remember(value) { QRCodeWriter().encode(value, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.MARGIN to 4)) }
    Canvas(Modifier.size(PickleTheme.sizes.qr).semantics { contentDescription = label }) {
        val cell = size.width / matrix.width
        drawRect(QrLight)
        for (x in 0 until matrix.width) {
            for (y in 0 until matrix.height) {
                if (matrix[x, y]) drawRect(QrDark, Offset(x * cell, y * cell), Size(cell, cell))
            }
        }
    }
}

private fun copy(context: Context, id: String) {
    context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("pickle id", id))
}

internal fun share(context: Context, link: String) {
    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link)
    context.startActivity(Intent.createChooser(send, null))
}
