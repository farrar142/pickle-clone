package app.pickleclone.ui.peer

import org.jetbrains.compose.resources.StringResource
import app.pickleclone.ui.saveFailure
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
import app.pickleclone.ui.resources.blocked_empty
import app.pickleclone.ui.resources.blocked_unblock
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.category_belief
import app.pickleclone.ui.resources.category_general
import app.pickleclone.ui.resources.category_health
import app.pickleclone.ui.resources.category_hobby
import app.pickleclone.ui.resources.category_money
import app.pickleclone.ui.resources.category_other
import app.pickleclone.ui.resources.category_place
import app.pickleclone.ui.resources.category_relationship
import app.pickleclone.ui.resources.category_schedule
import app.pickleclone.ui.resources.contact_add
import app.pickleclone.ui.resources.contact_delete
import app.pickleclone.ui.resources.error_save_failed
import app.pickleclone.ui.resources.fact_delete_title
import app.pickleclone.ui.resources.fact_detail
import app.pickleclone.ui.resources.fact_edit
import app.pickleclone.ui.resources.fact_edit_title
import app.pickleclone.ui.resources.fact_level_question
import app.pickleclone.ui.resources.fact_level_rule
import app.pickleclone.ui.resources.facts_empty
import app.pickleclone.ui.resources.list_failed
import app.pickleclone.ui.resources.my_never
import app.pickleclone.ui.resources.never_empty
import app.pickleclone.ui.resources.never_removed
import app.pickleclone.ui.resources.never_undo
import app.pickleclone.ui.resources.peer_dismiss
import app.pickleclone.ui.resources.unblock_message
import app.pickleclone.ui.resources.unblock_title
import app.pickleclone.ui.resources.vault_update
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

private const val NEVER_MAX = 100

/** 바꾸는 호출 하나. 되면 다시 읽고, 안 되면 [failed]. */
private class Changes(private val run: (suspend () -> ApiResult<Unit>, () -> Unit) -> Unit, val failed: StringResource?) {
    operator fun invoke(call: suspend () -> ApiResult<Unit>, done: () -> Unit) = run(call, done)
}

@Composable
private fun rememberChanges(reload: () -> Unit): Changes {
    val scope = rememberCoroutineScope()
    var failed by remember { mutableStateOf<StringResource?>(null) }
    return Changes({ call, done ->
        failed = null
        scope.launch {
            val r = call()
            if (r is ApiResult.Ok) {
                done()
                reload()
            } else {
                failed = saveFailure(r, Res.string.error_save_failed)
            }
        }
    }, failed)
}

/** 「말하지 않는 것」. */
@Composable
fun NeverPage(ui: ContactsUi) {
    val loader = rememberLoad<List<NeverItem>>(Unit) { ui.service.neverItems() }
    val change = rememberChanges(loader.reload)
    var input by rememberSaveable { mutableStateOf("") }
    // 지운 줄은 이 화면에 있는 동안 되돌릴 수 있다.
    var removed by remember { mutableStateOf(listOf<NeverItem>()) }
    Column(Modifier.fillMaxSize().imePadding()) {
        LoadContent(loader, Res.string.list_failed) { items ->
            val inset = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)
            Column(inset.padding(top = PickleTheme.spacing.sm), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                PickleField(input, { input = it.take(NEVER_MAX) }, label = stringResource(Res.string.my_never), showLabel = false)
                PickleButton(stringResource(Res.string.contact_add), { change({ ui.service.addNever(input.trim()) }) { input = "" } }, Modifier.fillMaxWidth(), enabled = input.isNotBlank())
                change.failed?.let { ErrorBox(stringResource(it)) }
            }
            if (items.isEmpty() && removed.isEmpty()) {
                EmptyView(stringResource(Res.string.never_empty))
            } else {
                LazyColumn(Modifier.fillMaxSize()) {
                    items(items, key = { it.id }) { item ->
                        ListRow(item.text, trailing = {
                            PickleButton(stringResource(Res.string.contact_delete), { change({ ui.service.deleteNever(item.id) }) { removed = removed + item } }, kind = ButtonKind.TextDanger)
                        })
                    }
                    items(removed, key = { "removed:${it.id}" }) { item ->
                        ListRow(item.text, detail = stringResource(Res.string.never_removed), trailing = {
                            PickleButton(stringResource(Res.string.never_undo), { change({ ui.service.addNever(item.text) }) { removed = removed - item } }, kind = ButtonKind.Text)
                        })
                    }
                }
            }
        }
    }
}

/** 「차단한 사람」. */
@Composable
fun BlockedPage(ui: ContactsUi) {
    val loader = rememberLoad<List<BlockedPerson>>(Unit) { ui.service.blocks() }
    val change = rememberChanges(loader.reload)
    var unblocking by remember { mutableStateOf<BlockedPerson?>(null) }
    unblocking?.let { p ->
        PickleConfirmDialog(
            title = stringResource(Res.string.unblock_title, p.name),
            message = stringResource(Res.string.unblock_message),
            confirm = stringResource(Res.string.blocked_unblock),
            dismiss = stringResource(Res.string.peer_dismiss),
            onDismiss = { unblocking = null },
            onConfirm = {
                unblocking = null
                change({ ui.service.unblock(p.id) }) {}
            },
        )
    }
    Column(Modifier.fillMaxSize()) {
        change.failed?.let { ErrorBox(stringResource(it), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm)) }
        LoadContent(loader, Res.string.list_failed) { people ->
            if (people.isEmpty()) return@LoadContent EmptyView(stringResource(Res.string.blocked_empty))
            LazyColumn(Modifier.fillMaxSize()) {
                items(people, key = { it.id }) { p ->
                    ListRow(p.name, trailing = {
                        PickleButton(stringResource(Res.string.blocked_unblock), { unblocking = p }, kind = ButtonKind.Text)
                    })
                }
            }
        }
    }
}

private val CATEGORIES = listOf(
    "general" to Res.string.category_general,
    "hobby" to Res.string.category_hobby,
    "schedule" to Res.string.category_schedule,
    "place" to Res.string.category_place,
    "health" to Res.string.category_health,
    "money" to Res.string.category_money,
    "relationship" to Res.string.category_relationship,
    "belief" to Res.string.category_belief,
    "other" to Res.string.category_other,
)

/** 분류를 고를 때의 「누구까지」(명세 05 §6). */
private val OPEN_CATEGORIES = setOf("general", "hobby", "schedule", "place")

private fun categoryLevel(category: String) = when (category) {
    "hobby" -> "acquaintance"
    "general" -> "close"
    else -> "all"
}

/** 「피클이 아는 것」. */
@Composable
fun FactsPage(ui: ContactsUi) {
    val loader = rememberLoad<List<Fact>>(Unit) { ui.service.facts() }
    val change = rememberChanges(loader.reload)
    var editing by remember { mutableStateOf<Fact?>(null) }
    var deleting by remember { mutableStateOf<Fact?>(null) }
    Column(Modifier.fillMaxSize()) {
        change.failed?.let { ErrorBox(stringResource(it), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)) }
        LoadContent(loader, Res.string.list_failed) { facts ->
            if (facts.isEmpty()) return@LoadContent EmptyView(stringResource(Res.string.facts_empty))
            LazyColumn(Modifier.fillMaxSize()) {
                items(facts, key = { it.id }) { f ->
                    val category = CATEGORIES.firstOrNull { it.first == f.category }?.second ?: Res.string.category_other
                    ListRow(
                        f.text,
                        detail = stringResource(Res.string.fact_detail, stringResource(category), stringResource(levelLabel(f.minLevel))),
                        below = {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                PickleButton(stringResource(Res.string.fact_edit), { editing = f }, kind = ButtonKind.Text)
                                PickleButton(stringResource(Res.string.contact_delete), { deleting = f }, kind = ButtonKind.TextDanger)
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
            title = stringResource(Res.string.fact_delete_title),
            message = fact.text,
            confirm = stringResource(Res.string.contact_delete),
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
        title = stringResource(Res.string.fact_edit_title),
        confirm = stringResource(Res.string.vault_update),
        dismiss = stringResource(Res.string.cancel),
        confirmEnabled = draft.text.isNotBlank(),
        onDismiss = onDismiss,
        onConfirm = { onSave(draft.copy(text = draft.text.trim())) },
    ) {
        PickleField(draft.text, { draft = draft.copy(text = it) }, stringResource(Res.string.fact_edit_title), singleLine = false, showLabel = false)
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
        val locked = draft.category !in OPEN_CATEGORIES
        Text(stringResource(Res.string.fact_level_question), style = MaterialTheme.typography.labelMedium)
        Text(stringResource(Res.string.fact_level_rule), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Column(Modifier.selectableGroup()) {
            for ((level, _) in CONTACT_LEVELS) {
                LevelRow(level, draft.minLevel == level, enabled = !locked || level == "all") { draft = draft.copy(minLevel = level) }
            }
        }
    }
}
