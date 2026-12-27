package app.pickleclone.ui.peer

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import app.pickleclone.R
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.EmptyView
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.BlockedPerson
import app.pickleclone.protocol.Fact
import app.pickleclone.protocol.NeverItem
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.vault_update
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

private const val NEVER_MAX = 100

/** 바꾸는 호출 하나. 되면 다시 읽고, 안 되면 [failed]. */
private class Changes(private val run: (suspend () -> ApiResult<Unit>, () -> Unit) -> Unit, val failed: Boolean) {
    operator fun invoke(call: suspend () -> ApiResult<Unit>, done: () -> Unit) = run(call, done)
}

@Composable
private fun rememberChanges(reload: () -> Unit): Changes {
    val scope = rememberCoroutineScope()
    var failed by remember { mutableStateOf(false) }
    return Changes({ call, done ->
        failed = false
        scope.launch {
            if (call() is ApiResult.Ok) {
                done()
                reload()
            } else {
                failed = true
            }
        }
    }, failed)
}

/** 「말하지 않는 것」. */
@Composable
internal fun NeverPage(ui: ContactsUi) {
    val loader = rememberLoad<List<NeverItem>>(Unit) { ui.service.neverItems() }
    val change = rememberChanges(loader.reload)
    var input by rememberSaveable { mutableStateOf("") }
    // 지운 줄은 이 화면에 있는 동안 되돌릴 수 있다.
    var removed by remember { mutableStateOf(listOf<NeverItem>()) }
    Column(Modifier.fillMaxSize().imePadding()) {
        LoadContent(loader, R.string.list_failed) { items ->
            val inset = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)
            Column(inset.padding(top = PickleTheme.spacing.sm), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                PickleField(input, { input = it.take(NEVER_MAX) }, label = stringResource(R.string.my_never), showLabel = false)
                PickleButton(stringResource(R.string.contact_add), { change({ ui.service.addNever(input.trim()) }) { input = "" } }, Modifier.fillMaxWidth(), enabled = input.isNotBlank())
                if (change.failed) ErrorBox(stringResource(R.string.error_save_failed))
            }
            if (items.isEmpty() && removed.isEmpty()) {
                EmptyView(stringResource(R.string.never_empty))
            } else {
                LazyColumn(Modifier.fillMaxSize()) {
                    items(items, key = { it.id }) { item ->
                        ListRow(item.text, trailing = {
                            PickleButton(stringResource(R.string.contact_delete), { change({ ui.service.deleteNever(item.id) }) { removed = removed + item } }, kind = ButtonKind.TextDanger)
                        })
                    }
                    items(removed, key = { "removed:${it.id}" }) { item ->
                        ListRow(item.text, detail = stringResource(R.string.never_removed), trailing = {
                            PickleButton(stringResource(R.string.never_undo), { change({ ui.service.addNever(item.text) }) { removed = removed - item } }, kind = ButtonKind.Text)
                        })
                    }
                }
            }
        }
    }
}

/** 「차단한 사람」. */
@Composable
internal fun BlockedPage(ui: ContactsUi) {
    val loader = rememberLoad<List<BlockedPerson>>(Unit) { ui.service.blocks() }
    val change = rememberChanges(loader.reload)
    var unblocking by remember { mutableStateOf<BlockedPerson?>(null) }
    unblocking?.let { p ->
        PickleConfirmDialog(
            title = stringResource(R.string.unblock_title, p.name),
            message = stringResource(R.string.unblock_message),
            confirm = stringResource(R.string.blocked_unblock),
            dismiss = stringResource(R.string.peer_dismiss),
            onDismiss = { unblocking = null },
            onConfirm = {
                unblocking = null
                change({ ui.service.unblock(p.id) }) {}
            },
        )
    }
    Column(Modifier.fillMaxSize()) {
        if (change.failed) ErrorBox(stringResource(R.string.error_save_failed), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm))
        LoadContent(loader, R.string.list_failed) { people ->
            if (people.isEmpty()) return@LoadContent EmptyView(stringResource(R.string.blocked_empty))
            LazyColumn(Modifier.fillMaxSize()) {
                items(people, key = { it.id }) { p ->
                    ListRow(p.name, trailing = {
                        PickleButton(stringResource(R.string.blocked_unblock), { unblocking = p }, kind = ButtonKind.Text)
                    })
                }
            }
        }
    }
}

private val CATEGORIES = listOf(
    "general" to R.string.category_general,
    "hobby" to R.string.category_hobby,
    "schedule" to R.string.category_schedule,
    "place" to R.string.category_place,
    "health" to R.string.category_health,
    "money" to R.string.category_money,
    "relationship" to R.string.category_relationship,
    "belief" to R.string.category_belief,
    "other" to R.string.category_other,
)

/** 분류를 고를 때의 「누구까지」(명세 05 §6). */
private fun categoryLevel(category: String) = when (category) {
    "general", "hobby" -> "acquaintance"
    "schedule", "place" -> "close"
    else -> "all"
}

/** 「피클이 아는 것」. */
@Composable
internal fun FactsPage(ui: ContactsUi) {
    val loader = rememberLoad<List<Fact>>(Unit) { ui.service.facts() }
    val change = rememberChanges(loader.reload)
    var editing by remember { mutableStateOf<Fact?>(null) }
    var deleting by remember { mutableStateOf<Fact?>(null) }
    Column(Modifier.fillMaxSize()) {
        if (change.failed) ErrorBox(stringResource(R.string.error_save_failed), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal))
        LoadContent(loader, R.string.list_failed) { facts ->
            if (facts.isEmpty()) return@LoadContent EmptyView(stringResource(R.string.facts_empty))
            LazyColumn(Modifier.fillMaxSize()) {
                items(facts, key = { it.id }) { f ->
                    val category = CATEGORIES.firstOrNull { it.first == f.category }?.second ?: R.string.category_other
                    ListRow(
                        f.text,
                        detail = stringResource(R.string.fact_detail, stringResource(category), stringResource(levelLabel(f.minLevel))),
                        below = {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                PickleButton(stringResource(R.string.fact_edit), { editing = f }, kind = ButtonKind.Text)
                                PickleButton(stringResource(R.string.contact_delete), { deleting = f }, kind = ButtonKind.TextDanger)
                            }
                        },
                    )
                }
            }
        }
    }
    editing?.let { fact ->
        FactDialog(fact, onDismiss = { editing = null }) { next ->
            editing = null
            change({ ui.service.updateFact(next.id, next.text, next.category, next.minLevel) }) {}
        }
    }
    deleting?.let { fact ->
        PickleConfirmDialog(
            title = stringResource(R.string.fact_delete_title),
            message = fact.text,
            confirm = stringResource(R.string.contact_delete),
            dismiss = stringResource(Res.string.cancel),
            danger = true,
            onDismiss = { deleting = null },
            onConfirm = {
                deleting = null
                change({ ui.service.deleteFact(fact.id) }) {}
            },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FactDialog(fact: Fact, onDismiss: () -> Unit, onSave: (Fact) -> Unit) {
    var draft by remember(fact) { mutableStateOf(fact) }
    PickleConfirmDialog(
        title = stringResource(R.string.fact_edit_title),
        confirm = stringResource(Res.string.vault_update),
        dismiss = stringResource(Res.string.cancel),
        confirmEnabled = draft.text.isNotBlank(),
        onDismiss = onDismiss,
        onConfirm = { onSave(draft.copy(text = draft.text.trim())) },
    ) {
        PickleField(draft.text, { draft = draft.copy(text = it) }, stringResource(R.string.fact_edit_title), singleLine = false, showLabel = false)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            for ((value, label) in CATEGORIES) {
                FilterChip(
                    selected = value == draft.category,
                    onClick = { draft = draft.copy(category = value, minLevel = categoryLevel(value)) },
                    label = { Text(stringResource(label)) },
                )
            }
        }
        // 민감한 분류는 「전부 공유」 아래로 내리지 못한다.
        val locked = categoryLevel(draft.category) == "all"
        Text(stringResource(R.string.fact_level_question), style = MaterialTheme.typography.labelMedium)
        Text(stringResource(R.string.fact_level_rule), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Column(Modifier.selectableGroup()) {
            for ((level, _) in CONTACT_LEVELS) {
                LevelRow(level, draft.minLevel == level, enabled = !locked || level == "all") { draft = draft.copy(minLevel = level) }
            }
        }
    }
}
