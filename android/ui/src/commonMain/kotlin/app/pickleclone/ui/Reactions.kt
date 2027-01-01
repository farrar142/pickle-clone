package app.pickleclone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleSheet
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.emoji_add
import app.pickleclone.ui.resources.emoji_more
import app.pickleclone.ui.resources.emoji_remove
import app.pickleclone.ui.resources.emoji_title
import app.pickleclone.ui.resources.emoji_type
import org.jetbrains.compose.resources.stringResource

/** 메뉴에 바로 보이는 이모지 수. */
internal const val QUICK_EMOJIS = 5

/** 아직 쓴 것이 없을 때의 메뉴 이모지. */
internal val DEFAULT_EMOJIS = listOf("👍", "❤️", "😂", "😮", "😢")

private val ALL_EMOJIS = listOf(
    "😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 🧐",
    "😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 💀 💩 🤡 👻 👽 🤖 🎃 😺 😸 😹 😻 😽 🙀 😿",
    "👋 🤚 ✋ 🖖 👌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 ✍️ 💪 👀 🧠 👶 🧒 👦 👧 🧑 👨 👩 🧓 👴 👵",
    "❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💯 💢 💥 💫 💦 💨 💬 💭 💤 ✨ ⭐ 🌟 🔥 🎉 🎊 🎈 🎁 🏆 🥇 ✅ ❌ ❓ ❗ ⚠️",
    "🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🙈 🙉 🙊 🐔 🐧 🐦 🐤 🦆 🦅 🦉 🐴 🦄 🐝 🦋 🐢 🐍 🐙 🐠 🐬 🐳 🌵 🎄 🌲 🌴 🌱 🍀 🍁 🌷 🌹 🌻 🌸 🌞 🌙 ☀️ ⛅ 🌧️ ❄️ ☃️ 🌈",
    "🍎 🍊 🍋 🍌 🍉 🍇 🍓 🍒 🍑 🥝 🍅 🥑 🥕 🌽 🌶️ 🥒 🍞 🧀 🍖 🍗 🥩 🍔 🍟 🍕 🌭 🥪 🌮 🍜 🍲 🍛 🍣 🍱 🥟 🍙 🍚 🍦 🍰 🎂 🍫 🍬 🍿 🍩 🍪 ☕ 🍵 🥤 🍺 🍻 🥂 🍷",
    "⚽ 🏀 🏈 ⚾ 🎾 🏐 🎱 🏓 🏸 🥅 ⛳ 🎣 🥊 🎽 ⛸️ 🎿 🏂 🏋️ 🏃 🚶 🧘 🏊 🚴 🎮 🎲 🎯 🎳 🎨 🎬 🎤 🎧 🎵 🎶 🎹 🥁 🎸 🎻",
    "🚗 🚕 🚌 🏎️ 🚓 🚑 🚒 🚚 🚲 🛵 🏍️ 🚨 🚅 🚆 🚇 ✈️ 🛫 🚀 🛸 🚁 ⛵ 🚤 🚢 ⚓ ⛽ 🚦 🗺️ 🗽 🗼 🏰 🎡 🎢 🏖️ 🏝️ ⛰️ 🏕️ 🏠 🏢 🏥 🏦 🏨 🏪 🏫",
    "⌚ 📱 💻 ⌨️ 🖥️ 🖨️ 📷 📹 📞 ☎️ 📺 📻 ⏰ ⌛ 💡 🔦 💸 💵 💰 💳 💎 🔧 🔨 🔑 🚪 🛏️ 🛋️ 🚿 🛁 🧹 🧺 🛒 ✉️ 📩 📦 📝 📁 📅 📈 📉 📌 📎 ✂️ 🔒 🔓 🔔 🔍",
).map { it.split(' ') }

/** 말 아래에 달린 반응. 누르면 뗀다. */
@Composable
internal fun ReactionChips(reactions: List<String>, onRemove: ((String) -> Unit)?) {
    if (reactions.isEmpty()) return
    FlowRow(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) {
        reactions.forEach { emoji ->
            val label = stringResource(Res.string.emoji_remove, emoji)
            Box(
                Modifier.heightIn(min = PickleTheme.sizes.touchTarget).widthIn(min = PickleTheme.sizes.touchTarget)
                    .then(if (onRemove != null) Modifier.clickable(role = Role.Button) { onRemove(emoji) } else Modifier)
                    .semantics { contentDescription = label },
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    emoji,
                    Modifier.background(MaterialTheme.colorScheme.surfaceVariant, PickleTheme.shapes.pill).padding(horizontal = PickleTheme.spacing.sm, vertical = PickleTheme.spacing.xs),
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        }
    }
}

@Composable
private fun EmojiCell(emoji: String, on: Boolean, onClick: () -> Unit) {
    Box(
        Modifier.size(PickleTheme.sizes.touchTarget)
            .then(if (on) Modifier.background(MaterialTheme.colorScheme.primaryContainer, PickleTheme.shapes.pill) else Modifier)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { selected = on },
        contentAlignment = Alignment.Center,
    ) { Text(emoji, style = MaterialTheme.typography.titleMedium) }
}

/** 메뉴 맨 위의 최근 이모지와 「더 보기」. */
@Composable
internal fun QuickReactions(recent: List<String>, reactions: List<String>, onPick: (String) -> Unit, onMore: () -> Unit) {
    val more = stringResource(Res.string.emoji_more)
    Row(Modifier.padding(horizontal = PickleTheme.spacing.sm)) {
        recent.take(QUICK_EMOJIS).forEach { emoji -> EmojiCell(emoji, emoji in reactions) { onPick(emoji) } }
        Box(
            Modifier.size(PickleTheme.sizes.touchTarget).clickable(role = Role.Button, onClick = onMore).semantics { contentDescription = more },
            contentAlignment = Alignment.Center,
        ) { Text("＋", style = MaterialTheme.typography.titleMedium) }
    }
}

/** 전체 고르기. 목록에 없는 것은 키보드의 이모지를 넣어 단다. */
@Composable
internal fun EmojiSheet(reactions: List<String>, onPick: (String) -> Unit, onDismiss: () -> Unit) {
    var typed by remember { mutableStateOf("") }
    PickleSheet(stringResource(Res.string.emoji_title), onDismiss) {
        Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(typed, { typed = it.trim() }, Modifier.weight(1f), label = { Text(stringResource(Res.string.emoji_type)) }, singleLine = true)
                PickleButton(stringResource(Res.string.emoji_add), { onPick(typed) }, kind = ButtonKind.Text, enabled = typed.isNotEmpty())
            }
            ALL_EMOJIS.forEach { group ->
                FlowRow(Modifier.fillMaxWidth().padding(top = PickleTheme.spacing.md)) {
                    group.forEach { emoji -> EmojiCell(emoji, emoji in reactions) { onPick(emoji) } }
                }
            }
        }
    }
}
