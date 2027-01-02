package app.pickleclone.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.CardState
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.QuoteBlock
import app.pickleclone.designsystem.ResultKind
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.designsystem.StatusCard
import app.pickleclone.designsystem.Text
import app.pickleclone.designsystem.effectiveFontScale
import app.pickleclone.interpreter.ResolvedNode
import app.pickleclone.interpreter.Value
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.close
import app.pickleclone.ui.resources.confirm
import app.pickleclone.ui.resources.connect_retry
import app.pickleclone.ui.resources.permission_answer_waiting
import app.pickleclone.ui.resources.vault_access_done
import app.pickleclone.ui.resources.vault_access_failed
import app.pickleclone.ui.resources.vault_access_note
import app.pickleclone.ui.resources.vault_access_note_days
import app.pickleclone.ui.resources.vault_access_off
import app.pickleclone.ui.resources.vault_access_on
import app.pickleclone.ui.resources.vault_access_title
import app.pickleclone.ui.resources.vault_admin_can_see
import app.pickleclone.ui.resources.vault_came_through
import app.pickleclone.ui.resources.vault_card_enter
import app.pickleclone.ui.resources.vault_card_row
import app.pickleclone.ui.resources.vault_card_saved
import app.pickleclone.ui.resources.vault_card_site_ended_title
import app.pickleclone.ui.resources.vault_card_site_title
import app.pickleclone.ui.resources.vault_card_tail
import app.pickleclone.ui.resources.vault_check_address
import app.pickleclone.ui.resources.vault_code
import app.pickleclone.ui.resources.vault_code_by_app
import app.pickleclone.ui.resources.vault_code_by_email
import app.pickleclone.ui.resources.vault_code_by_sms
import app.pickleclone.ui.resources.vault_code_sent
import app.pickleclone.ui.resources.vault_code_title
import app.pickleclone.ui.resources.vault_confirmed
import app.pickleclone.ui.resources.vault_confirmed_purchase
import app.pickleclone.ui.resources.vault_create_key
import app.pickleclone.ui.resources.vault_do_not_fill
import app.pickleclone.ui.resources.vault_error_invalid
import app.pickleclone.ui.resources.vault_error_network
import app.pickleclone.ui.resources.vault_expired
import app.pickleclone.ui.resources.vault_fill_at
import app.pickleclone.ui.resources.vault_fill_here
import app.pickleclone.ui.resources.vault_forgot
import app.pickleclone.ui.resources.vault_hand_over
import app.pickleclone.ui.resources.vault_hand_over_note
import app.pickleclone.ui.resources.vault_hand_over_note_anywhere
import app.pickleclone.ui.resources.vault_handed
import app.pickleclone.ui.resources.vault_input_needed
import app.pickleclone.ui.resources.vault_item_site_ended_title
import app.pickleclone.ui.resources.vault_item_site_title
import app.pickleclone.ui.resources.vault_key_mismatch
import app.pickleclone.ui.resources.vault_key_needed
import app.pickleclone.ui.resources.vault_load_failed
import app.pickleclone.ui.resources.vault_login
import app.pickleclone.ui.resources.vault_login_title
import app.pickleclone.ui.resources.vault_model_said
import app.pickleclone.ui.resources.vault_new_key
import app.pickleclone.ui.resources.vault_not_applied
import app.pickleclone.ui.resources.vault_only_sites
import app.pickleclone.ui.resources.vault_password
import app.pickleclone.ui.resources.vault_pay_and_fill
import app.pickleclone.ui.resources.vault_payment_title
import app.pickleclone.ui.resources.vault_protect_card
import app.pickleclone.ui.resources.vault_protect_card_sent
import app.pickleclone.ui.resources.vault_protect_code
import app.pickleclone.ui.resources.vault_protect_login
import app.pickleclone.ui.resources.vault_protect_login_fill
import app.pickleclone.ui.resources.vault_protect_login_sent
import app.pickleclone.ui.resources.vault_protect_secret
import app.pickleclone.ui.resources.vault_protect_secret_once
import app.pickleclone.ui.resources.vault_refused
import app.pickleclone.ui.resources.vault_remember
import app.pickleclone.ui.resources.vault_remember_secret
import app.pickleclone.ui.resources.vault_remember_secret_through
import app.pickleclone.ui.resources.vault_remember_through
import app.pickleclone.ui.resources.vault_save
import app.pickleclone.ui.resources.vault_save_failed
import app.pickleclone.ui.resources.vault_saved
import app.pickleclone.ui.resources.vault_secret_row
import app.pickleclone.ui.resources.vault_site
import app.pickleclone.ui.resources.vault_site_wrong
import app.pickleclone.ui.resources.vault_update
import app.pickleclone.ui.resources.vault_update_app
import app.pickleclone.ui.resources.vault_username
import app.pickleclone.ui.resources.vault_value
import app.pickleclone.ui.resources.vault_for_server
import app.pickleclone.ui.resources.vault_via
import app.pickleclone.ui.resources.vault_wrong_code
import app.pickleclone.ui.resources.vault_wrong_password
import app.pickleclone.vault.KeyState
import app.pickleclone.vault.SetupSubject
import app.pickleclone.vault.Vault
import app.pickleclone.vault.VaultError
import app.pickleclone.vault.VaultResult
import app.pickleclone.vault.storedSite
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

const val SECRET_FORM = "SecretForm"

private fun ResolvedNode.text(key: String): String? = (props[key] as? Value.Str)?.v?.takeIf { it.isNotEmpty() }

/** 이 앱 판이 그릴 줄 아는 양식. */
private val FORMS = setOf("login", "access", "code", "card", "secret", "card_site", "item_site")

/** `vault_fill` 이 띄우는 「넣는 곳」 확인. */
private val CONFIRM_FORMS = setOf("card_site", "item_site")

private const val PURCHASE_TITLE_MAX = 40
private const val PURCHASE_LINE_MAX = 60
private const val PURCHASE_LINES = 5
private const val STACKED_FONT_SCALE = 1.3f

/** 「넣는 곳」 확인에 필요한 것. 호스트는 서버가 지금 화면에서 정한 그대로다. */
private class CardSite(val item: PlaceItem, val recordId: String, val chain: List<String>, val purchaseTitle: String?, val purchaseLines: List<String>)

/** 넣으려는 것: 카드, 또는 사이트를 정하지 않은 비밀 값. */
private sealed interface PlaceItem {
    class Card(val last4: String) : PlaceItem
    class Secret(val label: String) : PlaceItem
}

private fun ResolvedNode.cardSite(): CardSite? {
    val item = if (text("form") == "item_site") PlaceItem.Secret(text("label") ?: return null) else PlaceItem.Card(text("cardLast4") ?: return null)
    val recordId = text("recordId") ?: return null
    val chain = (props["chain"] as? Value.Arr)?.items?.map { (it as? Value.Str)?.v ?: return null }?.takeIf { it.isNotEmpty() } ?: return null
    val purchase = (props["purchase"] as? Value.Obj)?.fields
    val title = (purchase?.get("title") as? Value.Str)?.v?.take(PURCHASE_TITLE_MAX)
    val lines = (purchase?.get("lines") as? Value.Arr)?.items.orEmpty()
        .mapNotNull { (it as? Value.Str)?.v?.take(PURCHASE_LINE_MAX) }
        .take(PURCHASE_LINES)
    return CardSite(item, recordId, chain, title, lines)
}

/** 한 카드의 진행: 한 번에 하나만 하고, 끝나면 닫힌 모양이 된다. */
internal class CardActions(private val vault: Vault, private val scope: CoroutineScope, private val subject: SetupSubject, private val armed: () -> Boolean) {
    var busy by mutableStateOf(false)
        private set
    var error by mutableStateOf<VaultError?>(null)
        private set
    var saved by mutableStateOf(false)
        private set
    var dismissed by mutableStateOf(false)
        private set

    /** 답을 보냈고 확정을 기다린다(서버가 붙들 수 있다). */
    var sending by mutableStateOf(false)
        private set

    fun save(action: suspend () -> VaultError?, onDone: () -> Unit = {}) = run(action, answers = true) {
        saved = true
        onDone()
    }

    fun dismiss(requestId: String, reason: String = "closed", what: String? = null) = run({ vault.dismiss(requestId, reason, what) }, answers = true) { dismissed = true }

    /** 「접근 켜기」: 카드는 열린 채로 두고 하던 것을 다시 할 수 있게 한다. */
    fun turnOn() = run(vault::turnOn) {}

    private fun run(action: suspend () -> VaultError?, answers: Boolean = false, onDone: () -> Unit) {
        if (busy || !armed()) return
        busy = true
        sending = answers
        // 접근 켜기 줄은 켜질 때까지 남는다.
        if (error != VaultError.AccessOff) error = null
        scope.launch {
            val result = action()
            busy = false
            sending = false
            error = result
            when (result) {
                null -> onDone()
                VaultError.NoKey -> vault.openSetup(subject)
                else -> Unit
            }
        }
    }
}

/**
 * 입력 카드 `vault-card@1`(명세 §2·§10). 서버는 어느 양식인지와 사이트·이름만 정하고,
 * 입력칸·단추는 여기 고정돼 있으며 넣은 값은 번들 해석기의 상태에 들어가지 않는다.
 */
@Composable
fun SecretFormCard(node: ResolvedNode, vault: Vault) {
    val form = node.text("form")
    val requestId = node.text("requestId")
    val confirm = form in CONFIRM_FORMS
    val cardSite = if (confirm) node.cardSite() else null
    if (form !in FORMS || requestId == null || (confirm && cardSite == null)) {
        CardFrame(false) { Text(stringResource(Res.string.vault_update_app), style = MaterialTheme.typography.bodyMedium) }
        return
    }
    val site = node.text("site").orEmpty()
    val status = node.text("status") ?: "open"
    val once = (node.props["once"] as? Value.Bool)?.v == true
    val scope = rememberCoroutineScope()
    val subject = when (form) {
        "card", "card_site" -> SetupSubject.CARD
        "secret" -> SetupSubject.SECRET
        else -> SetupSubject.LOGIN
    }
    val armed = LocalCardArmed.current
    val actions = remember(requestId) { CardActions(vault, scope, subject, armed) }
    val ready = !actions.busy && armed()
    val topHost = node.text("topHost")?.takeIf { it != site }
    val service = loginService(site, topHost)
    val name = service?.name ?: site
    val title = when (form) {
        "access" -> stringResource(if (status == "open" && !actions.saved) Res.string.vault_access_off else Res.string.vault_access_title)
        "code" -> stringResource(Res.string.vault_code_title, name)
        "card" -> stringResource(Res.string.vault_payment_title)
        "secret" -> node.text("label").orEmpty()
        // 답했거나 닫힌 카드는 묻는 말을 남기지 않는다.
        "card_site" -> stringResource(if (status == "open" && !actions.saved && !actions.dismissed) Res.string.vault_card_site_title else Res.string.vault_card_site_ended_title)
        "item_site" -> stringResource(if (status == "open" && !actions.saved && !actions.dismissed) Res.string.vault_item_site_title else Res.string.vault_item_site_ended_title)
        else -> stringResource(Res.string.vault_login_title, name)
    }
    val open = status == "open" && !actions.saved && !actions.dismissed && actions.error != VaultError.NotApplied
    val refused = if (confirm) stringResource(Res.string.vault_refused) else null

    // 서버가 닫은 카드는 서버의 말을 따른다. 내가 방금 한 것은 상태가 오기 전까지만 앱이 적는다.
    val ended = when {
        status == "done" -> node.text("doneText") ?: doneText(form, once, cardSite)
        // 서버가 시간이 지나 닫은 카드에는 말이 없다.
        status == "expired" -> node.text("doneText") ?: stringResource(Res.string.vault_expired)
        status != "open" -> node.text("doneText")
        actions.saved -> doneText(form, once, cardSite)
        actions.dismissed -> refused
        else -> null
    }?.let { storedText(it) }
    val done = status == "done" || (status == "open" && actions.saved)

    val drafts = LocalCardDrafts.current ?: remember { CardDrafts() }
    val used = node.text("username").takeIf { node.text("reason") == "wrong_password" }
    val draft = remember(drafts, requestId) { drafts.of(requestId, used.orEmpty()) }
    LaunchedEffect(open) { if (!open) drafts.drop(requestId) }
    val login = form == "login"
    val collapsed = login && draft.collapsed

    val close: @Composable () -> Unit = {
        IconButton(onClick = { actions.dismiss(requestId) }, enabled = ready) {
            Icon(painterResource(PickleIcons.Close), contentDescription = stringResource(Res.string.close), modifier = Modifier.size(PickleTheme.sizes.iconMd))
        }
    }
    CardFrame(open, close.takeIf { !login }) {
        val icon: (@Composable () -> Unit)? = if (!open) null else when (form) {
            "login", "code" -> ({ ServiceIcon(service, node.text("icon")) })
            "card" -> ({ GlyphIcon(PickleIcons.CreditCard) })
            "secret" -> ({ GlyphIcon(PickleIcons.Lock) })
            else -> null
        }
        // 목록의 서비스면 제목 아래에 전체 호스트, 아니면 제목이 호스트다. 호스트는 자르지 않는다.
        val address = when {
            form == "secret" -> site.takeIf { it.isNotEmpty() }
            !open || (!login && form != "code") -> null
            topHost != null -> stringResource(Res.string.vault_via, topHost, site)
            service != null -> site
            else -> null
        }
        CardHeader(title, address, icon, collapsed.takeIf { login && open }) { draft.collapsed = it }
        node.text("forServer")?.takeIf { open && login }?.let { Muted(stringResource(Res.string.vault_for_server, it, site)) }
        // 닫힌 뒤에도 무엇을 어디에 넣으려던 것인지는 남는다.
        if (cardSite != null) CardSiteRows(cardSite)
        // 넣기로 한 것은 답이지 결제가 끝났다는 뜻이 아니다.
        val doneKind = if (confirm) ResultKind.Answered else ResultKind.Succeeded
        ended?.let { ResultLine(if (done) doneKind else ResultKind.Declined, it) }
        if (open) {
            var forgetsUsername by remember(requestId) { mutableStateOf(false) }
            if (login) LaunchedEffect(requestId) { forgetsUsername = vault.canForgetUsername() }
            // 로그인 카드의 닫는 길은 키 상태와 무관하게 늘 있다.
            val menu: @Composable () -> Unit = { if (login) ForgotMenu(draft, actions, requestId, forgetsUsername) }
            val skip: @Composable () -> Unit = { if (login) SkipLogin(actions, requestId) }
            // 접으면 펼침과 닫기만, 키를 못 쓰면 그 안내 아래에 둘이 남는다.
            KeyGate(vault, subject, visible = !collapsed, otherwise = { menu(); skip() }) {
                if (actions.error == VaultError.AccessOff) {
                    Text(stringResource(Res.string.vault_access_off), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                    PickleButton(stringResource(Res.string.vault_access_on), actions::turnOn, Modifier.fillMaxWidth(), enabled = ready)
                }
                when (form) {
                    "access" -> {
                        // 일수는 금고에 닿은 여기서 읽는다. 밖에서 읽으면 끊긴 채 뜬 카드는 「다시 시도」 뒤에도 일수가 없다.
                        var accessDays by remember(requestId) { mutableStateOf<Int?>(null) }
                        LaunchedEffect(requestId) { accessDays = vault.turnOnDays() }
                        val appName = appName()
                        val note = accessDays?.let { stringResource(Res.string.vault_access_note_days, appName, it) } ?: stringResource(Res.string.vault_access_note, appName)
                        Text(note, style = MaterialTheme.typography.bodyMedium)
                        PickleButton(stringResource(Res.string.vault_access_on), { actions.save({ vault.approveAccess(requestId) }) }, Modifier.fillMaxWidth(), enabled = ready)
                        Muted(stringResource(Res.string.vault_admin_can_see))
                    }
                    "code" -> CodeForm(vault, actions, draft, requestId, site, node.text("reason"), node.text("channel"))
                    "card" -> CardForm(vault, actions, draft, requestId)
                    "secret" -> SecretValueForm(vault, actions, draft, requestId, node.text("label").orEmpty(), site, once)
                    "card_site", "item_site" -> cardSite?.let { CardSiteButtons(vault, actions, requestId, it) }
                    else -> {
                        LoginForm(vault, actions, draft, requestId, site, node.text("reason"), menu)
                        skip()
                    }
                }
            }
        }
        if (actions.sending) Muted(stringResource(Res.string.permission_answer_waiting))
        actions.error?.takeIf { it != VaultError.NoKey && it != VaultError.AccessOff }?.let { VaultErrorText(it, if (form == "access") Res.string.vault_access_failed else Res.string.vault_save_failed) }
        if (open && !collapsed) {
            when (form) {
                "login" -> Protection(Res.string.vault_protect_login, Res.string.vault_protect_login_sent, Res.string.vault_protect_login_fill)
                "code" -> Protection(Res.string.vault_protect_code)
                "card" -> Protection(Res.string.vault_protect_card, Res.string.vault_protect_card_sent)
                "secret" -> Protection(if (once) Res.string.vault_protect_secret_once else Res.string.vault_protect_secret)
            }
        }
    }
}

@Composable
private fun doneText(form: String?, once: Boolean, cardSite: CardSite?): String = stringResource(
    when (form) {
        "access" -> Res.string.vault_access_done
        "code" -> Res.string.vault_code_sent
        "card_site", "item_site" -> if (cardSite?.purchaseTitle != null || cardSite?.purchaseLines?.isNotEmpty() == true) Res.string.vault_confirmed_purchase else Res.string.vault_confirmed
        "card" -> Res.string.vault_card_saved
        "secret" -> if (once) Res.string.vault_handed else Res.string.vault_saved
        else -> Res.string.vault_saved
    },
)

@Composable
private fun Muted(text: String) {
    Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun Submit(label: StringResource, enabled: Boolean, onClick: () -> Unit) {
    PickleButton(stringResource(label), onClick, Modifier.fillMaxWidth(), enabled = enabled && LocalCardArmed.current())
}

@Composable
private fun LoginForm(vault: Vault, actions: CardActions, draft: CardDraft, requestId: String, site: String, reason: String?, menu: @Composable () -> Unit) {
    val wrong = reason == "wrong_password"
    SecureField(draft.username, { draft.username = it }, stringResource(Res.string.vault_username), keyboardType = KeyboardType.Email, enabled = !actions.busy)
    SecureField(
        draft.secret, { draft.secret = it }, stringResource(Res.string.vault_password), secret = true, enabled = !actions.busy,
        error = if (wrong) stringResource(Res.string.vault_wrong_password) else null,
        revealable = true,
    )
    menu()
    Submit(Res.string.vault_login, !actions.busy && draft.username.isNotBlank() && draft.secret.isNotEmpty()) {
        actions.save({ vault.saveLogin(requestId, site, draft.username, draft.secret) }, draft::clear)
    }
}

@Composable
private fun CodeForm(vault: Vault, actions: CardActions, draft: CardDraft, requestId: String, site: String, reason: String?, channel: String?) {
    when (channel) {
        "sms" -> Res.string.vault_code_by_sms
        "email" -> Res.string.vault_code_by_email
        "app" -> Res.string.vault_code_by_app
        else -> null
    }?.let { Muted(stringResource(it)) }
    SecureField(
        draft.secret, { draft.secret = it }, stringResource(Res.string.vault_code), enabled = !actions.busy,
        error = if (reason == "wrong_code") stringResource(Res.string.vault_wrong_code) else null,
    )
    Submit(Res.string.confirm, !actions.busy && draft.secret.isNotBlank()) {
        actions.save({ vault.handOver(requestId, site, draft.secret.trim()) }, draft::clear)
    }
}

@Composable
private fun CardForm(vault: Vault, actions: CardActions, draft: CardDraft, requestId: String) {
    val card = draft.card
    if (card == null) {
        Submit(Res.string.vault_card_enter, true) { draft.card = CardFieldsState() }
        return
    }
    CardFields(card, vault, !actions.busy)
    Submit(Res.string.vault_save, !actions.busy) {
        card.checked = true
        if (vault.cardProblems(card.input()).isEmpty()) actions.save({ card.note(vault.saveCard(requestId, card.input())) }, card::clear)
    }
}

@Composable
private fun SecretValueForm(vault: Vault, actions: CardActions, draft: CardDraft, requestId: String, label: String, site: String, once: Boolean) {
    SecureField(draft.secret, { draft.secret = it }, stringResource(Res.string.vault_value), secret = true, enabled = !actions.busy)
    // 화면이 있는 카드는 그 사이트에서 시작한다. 마지막 하나는 뺄 수 없다. 화면이 없던 카드는 여기서 적는다.
    val sites = draft.sites ?: SitesState(listOfNotNull(site.ifEmpty { null }?.let(::storedSite)), keepLast = true).also { draft.sites = it }
    if (!once) {
        SiteEditor(sites, !actions.busy, sites.problem.takeIf { sites.input.isNotBlank() })
        AllowPlainRow(draft.allowPlain, !actions.busy) { draft.allowPlain = it }
    }
    if (once) Muted(stringResource(if (site.isEmpty()) Res.string.vault_hand_over_note_anywhere else Res.string.vault_hand_over_note))
    val placed = once || sites.problem == null
    Submit(if (once) Res.string.vault_hand_over else Res.string.vault_update, !actions.busy && draft.secret.isNotEmpty() && placed) {
        actions.save({
            if (once) {
                vault.handOver(requestId, site.ifEmpty { null }, draft.secret)
            } else {
                vault.saveSecret(requestId, label, draft.secret, sites.all, draft.allowPlain)
            }
        }, draft::clear)
    }
}

/** 「피클이 적은 내용」은 주소 줄보다 위의 떨어진 칸, 「넣는 곳」과 「거쳐 온 화면」은 단추 바로 위다. */
@Composable
private fun CardSiteRows(site: CardSite) {
    LabelValues(
        when (val item = site.item) {
            is PlaceItem.Card -> listOf(stringResource(Res.string.vault_card_row) to stringResource(Res.string.vault_card_tail, item.last4))
            is PlaceItem.Secret -> listOf(stringResource(Res.string.vault_secret_row) to item.label)
        },
    )
    if (site.purchaseTitle != null || site.purchaseLines.isNotEmpty()) {
        QuoteBlock(stringResource(Res.string.vault_model_said)) {
            site.purchaseTitle?.let { Text(it, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis) }
            for (line in site.purchaseLines) Text(line, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    // 호스트는 자르지 않는다. 끝을 감추면 다른 곳으로 읽힌다.
    LabelValues(
        buildList {
            add(stringResource(Res.string.vault_fill_at) to site.chain.last())
            if (site.chain.size > 1) add(stringResource(Res.string.vault_came_through) to site.chain.dropLast(1).joinToString("\n"))
        },
    )
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
}

/** 라벨·값 한 줄. 값의 왼쪽 끝을 맞추고, 글씨를 크게 키우면 라벨 아래에 값을 둔다. */
@Composable
internal fun LabelValues(rows: List<Pair<String, String>>) {
    val stacked = effectiveFontScale() > STACKED_FONT_SCALE
    val columnGap = PickleTheme.spacing.lg
    val rowGap = PickleTheme.spacing.sm
    Layout(
        content = {
            for ((label, value) in rows) {
                Text(label, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(value, style = MaterialTheme.typography.titleMedium)
            }
        },
        modifier = Modifier.fillMaxWidth(),
    ) { measurables, constraints ->
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val labels = measurables.filterIndexed { i, _ -> i % 2 == 0 }.map { it.measure(loose) }
        val labelWidth = if (stacked) 0 else labels.maxOf { it.width } + columnGap.roundToPx()
        val values = measurables.filterIndexed { i, _ -> i % 2 == 1 }.map { it.measure(loose.copy(maxWidth = (constraints.maxWidth - labelWidth).coerceAtLeast(0))) }
        val heights = labels.indices.map { if (stacked) labels[it].height + values[it].height else maxOf(labels[it].height, values[it].height) }
        layout(constraints.maxWidth, heights.sum() + rowGap.roundToPx() * (rows.size - 1)) {
            var y = 0
            for (i in labels.indices) {
                labels[i].placeRelative(0, y)
                values[i].placeRelative(labelWidth, if (stacked) y + labels[i].height else y)
                y += heights[i] + rowGap.roundToPx()
            }
        }
    }
}

@Composable
private fun CardSiteButtons(vault: Vault, actions: CardActions, requestId: String, site: CardSite) {
    // 같은 곳은 (항목, 거쳐 온 화면 전체)다(명세 §5). 다른 가게를 거쳐 오면 같은 주소여도 다시 묻는다.
    val secret = site.item is PlaceItem.Secret
    val through = site.chain.size > 1
    Muted(stringResource(Res.string.vault_check_address))
    Text(
        stringResource(
            when {
                secret -> if (through) Res.string.vault_remember_secret_through else Res.string.vault_remember_secret
                through -> Res.string.vault_remember_through
                else -> Res.string.vault_remember
            },
        ),
        style = MaterialTheme.typography.titleSmall,
    )
    Submit(if (site.purchaseTitle != null) Res.string.vault_pay_and_fill else Res.string.vault_fill_here, !actions.busy) {
        actions.save({
            if (secret) vault.confirmItemSite(requestId, site.recordId, site.chain) else vault.confirmCardSite(requestId, site.recordId, site.chain)
        })
    }
    PickleButton(
        stringResource(Res.string.vault_do_not_fill), { actions.dismiss(requestId) }, Modifier.fillMaxWidth(), ButtonKind.Outline,
        enabled = !actions.busy && LocalCardArmed.current(),
    )
}

@Composable
internal fun VaultErrorText(error: VaultError, fallback: StringResource) {
    // 이미 저장한 카드는 번호 칸 아래에서 말한다.
    if (error == VaultError.CardExists) return
    Text(stringResource(vaultMessage(error, fallback)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
}

fun vaultMessage(error: VaultError, fallback: StringResource): StringResource = when (error) {
    VaultError.Network -> Res.string.vault_error_network
    VaultError.Invalid -> Res.string.vault_error_invalid
    VaultError.NotApplied -> Res.string.vault_not_applied
    else -> fallback
}

/**
 * 키가 있고 서버와 같을 때만 [content] 를 그린다. 아니면 키 설정 화면으로 가는 단추. [otherwise] 는 [content] 를
 * 못 그릴 때에도 남는 것이다. [visible] 이 아니어도 읽은 상태는 지킨다(접었다 펼 때 금고를 다시 읽지 않는다).
 */
@Composable
fun KeyGate(
    vault: Vault,
    subject: SetupSubject = SetupSubject.LOGIN,
    modifier: Modifier = Modifier,
    visible: Boolean = true,
    otherwise: @Composable () -> Unit = {},
    content: @Composable () -> Unit,
) {
    val revision by vault.revision.collectAsState()
    var attempt by remember { mutableIntStateOf(0) }
    var state by remember { mutableStateOf<VaultResult<KeyState>?>(null) }
    LaunchedEffect(revision, attempt) {
        state = when (val r = vault.status()) {
            is VaultResult.Ok -> VaultResult.Ok(r.value.key)
            is VaultResult.Failed -> r
        }
    }
    if (!visible) {
        otherwise()
        return
    }
    when (val s = state) {
        null -> Box(modifier.fillMaxWidth(), Alignment.Center) { Progress(small = true) }
        is VaultResult.Failed -> Column(modifier) {
            VaultErrorText(s.error, Res.string.vault_load_failed)
            PickleButton(stringResource(Res.string.connect_retry), { state = null; attempt++ }, kind = ButtonKind.Text)
        }
        is VaultResult.Ok -> when (s.value) {
            KeyState.Ready -> content()
            KeyState.NoServerKey -> KeyNotice(Res.string.vault_key_needed, Res.string.vault_create_key, modifier) { vault.openSetup(subject) }
            KeyState.Mismatch -> KeyNotice(Res.string.vault_key_mismatch, Res.string.vault_new_key, modifier, deviceName()) { vault.openSetup(subject) }
        }
    }
    if ((state as? VaultResult.Ok)?.value != KeyState.Ready) otherwise()
}

@Composable
private fun KeyNotice(message: StringResource, action: StringResource, modifier: Modifier, device: String = "", onClick: () -> Unit) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        Text(stringResource(message, device), style = MaterialTheme.typography.bodyMedium)
        val armed = LocalCardArmed.current
        PickleButton(stringResource(action), { if (armed()) onClick() }, Modifier.fillMaxWidth(), enabled = armed())
    }
}

/** 입력이 필요한 카드는 띠와 겨자색 테두리, 끝난 카드는 조용한 면. */
@Composable
private fun CardFrame(open: Boolean, close: (@Composable () -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) {
    StatusCard(if (open) CardState.Ask else CardState.Done, band = if (open) stringResource(Res.string.vault_input_needed) else null, bandAction = close, content = content)
}
