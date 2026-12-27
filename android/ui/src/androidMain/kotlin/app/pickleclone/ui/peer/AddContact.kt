package app.pickleclone.ui.peer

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
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import app.pickleclone.designsystem.BottomDock
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.InitialAvatar
import app.pickleclone.designsystem.OneLineText
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.QrDark
import app.pickleclone.designsystem.QrLight
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ContactLink
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.confirm
import app.pickleclone.ui.resources.connect_retry
import app.pickleclone.ui.resources.contact_add
import app.pickleclone.ui.resources.contact_add_failed
import app.pickleclone.ui.resources.contact_copy
import app.pickleclone.ui.resources.contact_id_failed
import app.pickleclone.ui.resources.contact_lookup_failed
import app.pickleclone.ui.resources.contact_my_id
import app.pickleclone.ui.resources.contact_my_qr
import app.pickleclone.ui.resources.contact_not_found
import app.pickleclone.ui.resources.contact_person
import app.pickleclone.ui.resources.contact_pickle
import app.pickleclone.ui.resources.contact_rotate
import app.pickleclone.ui.resources.contact_rotate_title
import app.pickleclone.ui.resources.contact_rotate_warning
import app.pickleclone.ui.resources.contact_same_alias
import app.pickleclone.ui.resources.contact_scan
import app.pickleclone.ui.resources.contact_scan_unavailable
import app.pickleclone.ui.resources.contact_self
import app.pickleclone.ui.resources.contact_share_link
import app.pickleclone.ui.resources.contact_their_id
import app.pickleclone.ui.resources.error_save_failed
import app.pickleclone.ui.resources.invite_link_create
import app.pickleclone.ui.resources.qr_unavailable
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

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
    var error by remember { mutableStateOf<StringResource?>(null) }
    var blocked by remember { mutableStateOf<StringResource?>(null) }
    val submit = { input.trim().takeIf { it.isNotEmpty() }?.let(onFound) ?: Unit }
    val side = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)
    val wide = side.fillMaxWidth()
    Column(
        Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(vertical = PickleTheme.spacing.lg),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        val id = rotated ?: mine.value
        if (id != null) {
            val link = ContactLink.of(ui.serverBaseUrl, id)
            Row(wide, verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(Res.string.contact_my_id), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    OneLineText(id, MaterialTheme.typography.titleLarge, MaterialTheme.colorScheme.onSurface)
                }
                PickleButton(stringResource(Res.string.contact_copy), { copy(context, id) }, kind = ButtonKind.Text)
            }
            QrImage(link, stringResource(Res.string.contact_my_qr))
            PickleButton(stringResource(Res.string.contact_share_link), { share(context, link) }, wide)
        } else if (mine.state is Load.Failed || mine.state is Load.Missing) {
            ErrorBox(stringResource(Res.string.contact_id_failed), side)
            PickleButton(stringResource(Res.string.connect_retry), mine.reload, kind = ButtonKind.Text)
        }
        PickleButton(
            stringResource(Res.string.contact_scan),
            {
                scope.launch {
                    error = null
                    blocked = null
                    val read = try {
                        ui.scanner.scan() ?: return@launch
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        blocked = (e as? QrScanBlocked)?.reason ?: Res.string.qr_unavailable
                        return@launch
                    }
                    val found = ContactLink.parse(read, ui.serverBaseUrl) ?: read.takeIf(BARE_ID::matches)
                    if (found != null) onFound(found) else error = Res.string.contact_not_found
                }
            },
            wide,
            ButtonKind.Outline,
        )
        SectionTitle(stringResource(Res.string.contact_their_id))
        PickleField(
            input,
            { input = it },
            stringResource(Res.string.contact_their_id),
            side,
            showLabel = false,
            placeholder = stringResource(Res.string.contact_their_id),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { submit() }),
        )
        PickleButton(stringResource(Res.string.confirm), { submit() }, wide, enabled = input.isNotBlank())
        error?.let { ErrorBox(stringResource(it), side) }
        blocked?.let { ErrorBox(stringResource(Res.string.contact_scan_unavailable, stringResource(it)), side) }
        PickleButton(stringResource(Res.string.invite_link_create), onInvite, wide, ButtonKind.Outline)
        if (id != null) PickleButton(stringResource(Res.string.contact_rotate), { confirming = true }, kind = ButtonKind.Text)
    }
    if (confirming) {
        PickleConfirmDialog(
            title = stringResource(Res.string.contact_rotate_title),
            message = stringResource(Res.string.contact_rotate_warning),
            confirm = stringResource(Res.string.contact_rotate),
            dismiss = stringResource(Res.string.cancel),
            danger = true,
            onDismiss = { confirming = false },
            onConfirm = {
                confirming = false
                scope.launch {
                    val r = ui.service.rotateId()
                    if (r is ApiResult.Ok) rotated = r.value
                    error = if (r is ApiResult.Ok) null else Res.string.error_save_failed
                }
            },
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
    val failedText = if ((found.state as? Load.Failed)?.status == 400) Res.string.contact_self else Res.string.contact_lookup_failed
    LoadContent(found, failedText, missing = Res.string.contact_not_found) { person ->
        Column(Modifier.fillMaxSize()) {
            Column(
                Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.xl),
                verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                InitialAvatar(person.ownerName)
                Named(Res.string.contact_pickle, person.pickleName, MaterialTheme.typography.titleLarge)
                Named(Res.string.contact_person, person.ownerName, MaterialTheme.typography.bodyLarge)
                // 같은 별명이 이미 있으면 ID 끝 4자로 가른다(명세 §7).
                if (contacts.value?.contacts.orEmpty().any { it.alias == person.pickleName || it.alias == person.ownerName }) {
                    ErrorBox(stringResource(Res.string.contact_same_alias, contactId.filter(Char::isLetterOrDigit).takeLast(4).uppercase()))
                }
                if (failed) ErrorBox(stringResource(Res.string.contact_add_failed))
            }
            BottomDock {
                PickleButton(
                  stringResource(Res.string.contact_add),
                  {
                      adding = true
                      failed = false
                      scope.launch {
                          if (ui.service.add(contactId) is ApiResult.Ok) onAdded() else failed = true
                          adding = false
                      }
                  },
                  Modifier.fillMaxWidth(),
                  enabled = !adding,
                )
            }
        }
    }
}

@Composable
private fun Named(label: StringResource, name: String, style: TextStyle) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(stringResource(label), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(name, style = style, color = MaterialTheme.colorScheme.onSurface)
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

internal fun copy(context: Context, id: String) {
    context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("pickle", id))
}

internal fun share(context: Context, link: String) {
    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link)
    context.startActivity(Intent.createChooser(send, null))
}
