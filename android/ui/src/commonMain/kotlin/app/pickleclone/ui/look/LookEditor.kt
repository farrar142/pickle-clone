package app.pickleclone.ui.look

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.LocalPickleLook
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleDisc
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.ScreenHeader
import app.pickleclone.protocol.LOOK_COLORS
import app.pickleclone.protocol.LOOK_CONSONANTS
import app.pickleclone.protocol.LOOK_FIGURES
import app.pickleclone.protocol.LOOK_MATERIALS
import app.pickleclone.protocol.PickleLook
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.look_color_blue
import app.pickleclone.ui.resources.look_color_brown
import app.pickleclone.ui.resources.look_color_indigo
import app.pickleclone.ui.resources.look_color_teal
import app.pickleclone.ui.resources.look_color_olive
import app.pickleclone.ui.resources.look_color_sky
import app.pickleclone.ui.resources.look_color_mint
import app.pickleclone.ui.resources.look_color_beige
import app.pickleclone.ui.resources.look_color_lavender
import app.pickleclone.ui.resources.look_color_lightpink
import app.pickleclone.ui.resources.look_color_lightblue
import app.pickleclone.ui.resources.look_color_grass
import app.pickleclone.ui.resources.look_color_gray
import app.pickleclone.ui.resources.look_color_green
import app.pickleclone.ui.resources.look_color_orange
import app.pickleclone.ui.resources.look_color_pink
import app.pickleclone.ui.resources.look_color_purple
import app.pickleclone.ui.resources.look_color_red
import app.pickleclone.ui.resources.look_color_yellow
import app.pickleclone.ui.resources.look_consonant
import app.pickleclone.ui.resources.look_default
import app.pickleclone.ui.resources.look_figure
import app.pickleclone.ui.resources.look_figure_bean
import app.pickleclone.ui.resources.look_figure_cloud
import app.pickleclone.ui.resources.look_figure_drop
import app.pickleclone.ui.resources.look_figure_flower
import app.pickleclone.ui.resources.look_figure_heart
import app.pickleclone.ui.resources.look_figure_round
import app.pickleclone.ui.resources.look_figure_square
import app.pickleclone.ui.resources.look_figure_star
import app.pickleclone.ui.resources.look_material_dots
import app.pickleclone.ui.resources.look_material_clay
import app.pickleclone.ui.resources.look_material_metal
import app.pickleclone.ui.resources.look_material_fuzz
import app.pickleclone.ui.resources.look_material_wool
import app.pickleclone.ui.resources.look_material_balloon
import app.pickleclone.ui.resources.look_material_glow
import app.pickleclone.ui.resources.look_material_ice
import app.pickleclone.ui.resources.look_material_gem
import app.pickleclone.ui.resources.look_material_jelly
import app.pickleclone.ui.resources.look_material_knit
import app.pickleclone.ui.resources.look_material_matte
import app.pickleclone.ui.resources.look_material_named
import app.pickleclone.ui.resources.look_plain
import app.pickleclone.ui.resources.look_save
import app.pickleclone.ui.resources.look_save_failed
import app.pickleclone.ui.resources.look_shape_named
import app.pickleclone.ui.resources.look_tab_color
import app.pickleclone.ui.resources.look_tab_material
import app.pickleclone.ui.resources.look_tab_shape
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/** 모습 편집이 쓰는 서버. [enabled] 가 false 면 편집 자리가 없다. */
class LookEditorUi(val enabled: suspend () -> Boolean, val save: suspend (PickleLook?) -> Boolean)

val LocalLookEditor = staticCompositionLocalOf<LookEditorUi?> { null }

private val COLOR_NAMES = mapOf(
    "green" to Res.string.look_color_green,
    "blue" to Res.string.look_color_blue,
    "purple" to Res.string.look_color_purple,
    "pink" to Res.string.look_color_pink,
    "red" to Res.string.look_color_red,
    "orange" to Res.string.look_color_orange,
    "yellow" to Res.string.look_color_yellow,
    "gray" to Res.string.look_color_gray,
    "brown" to Res.string.look_color_brown,
    "indigo" to Res.string.look_color_indigo,
    "teal" to Res.string.look_color_teal,
    "olive" to Res.string.look_color_olive,
    "sky" to Res.string.look_color_sky,
    "mint" to Res.string.look_color_mint,
    "beige" to Res.string.look_color_beige,
    "lavender" to Res.string.look_color_lavender,
    "lightpink" to Res.string.look_color_lightpink,
    "lightblue" to Res.string.look_color_lightblue,
    "grass" to Res.string.look_color_grass,
)
private val FIGURE_NAMES = mapOf(
    "round" to Res.string.look_figure_round,
    "drop" to Res.string.look_figure_drop,
    "bean" to Res.string.look_figure_bean,
    "cloud" to Res.string.look_figure_cloud,
    "star" to Res.string.look_figure_star,
    "heart" to Res.string.look_figure_heart,
    "square" to Res.string.look_figure_square,
    "flower" to Res.string.look_figure_flower,
)
private val MATERIAL_NAMES = mapOf(
    "matte" to Res.string.look_material_matte,
    "jelly" to Res.string.look_material_jelly,
    "knit" to Res.string.look_material_knit,
    "dots" to Res.string.look_material_dots,
    "clay" to Res.string.look_material_clay,
    "metal" to Res.string.look_material_metal,
    "fuzz" to Res.string.look_material_fuzz,
    "wool" to Res.string.look_material_wool,
    "balloon" to Res.string.look_material_balloon,
    "glow" to Res.string.look_material_glow,
    "ice" to Res.string.look_material_ice,
    "gem" to Res.string.look_material_gem,
)

private enum class Kind { Default, Plain, Shape }

private enum class Part { Color, Shape, Material }

/** 저장하지 않고 뒤로 가면 고른 것을 버린다. [tabs] 는 제목 줄 아래에 놓는다. */
@Composable
fun LookEditor(editor: LookEditorUi, country: String?, title: String, onBack: () -> Unit, tabs: @Composable () -> Unit = {}) {
    val saved = LocalPickleLook.current
    val figuresFirst = country == "US" || country == "JP"
    val own = if (figuresFirst) LOOK_FIGURES else LOOK_CONSONANTS
    // 저장한 모양이 이 국가의 목록에 없으면 두 목록을 모두 보인다.
    val shapes = if (saved?.shape == null || saved.shape in own) own else LOOK_CONSONANTS + LOOK_FIGURES
    var kind by rememberSaveable { mutableStateOf(when (saved?.kind) { null -> Kind.Default; "plain" -> Kind.Plain; else -> Kind.Shape }) }
    var color by rememberSaveable { mutableStateOf(saved?.color ?: "green") }
    var shape by rememberSaveable { mutableStateOf(saved?.shape ?: own.first()) }
    var material by rememberSaveable { mutableStateOf(saved?.material ?: "matte") }
    var part by rememberSaveable { mutableStateOf(Part.Color) }
    var failed by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val draft = when (kind) {
        Kind.Default -> null
        Kind.Plain -> PickleLook("plain", color)
        Kind.Shape -> PickleLook("shape", color, shape, material)
    }
    Column(Modifier.fillMaxSize()) {
        ScreenHeader(title, onBack = onBack, actions = {
            PickleButton(stringResource(Res.string.look_save), {
                saving = true
                failed = false
                scope.launch {
                    if (editor.save(draft)) onBack() else failed = true
                    saving = false
                }
            }, kind = ButtonKind.Text, enabled = !saving)
        })
        tabs()
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(PickleTheme.spacing.screenHorizontal),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            CompositionLocalProvider(LocalPickleLook provides draft) { PickleDisc(PickleTheme.sizes.pickleLg) }
            if (failed) Text(stringResource(Res.string.look_save_failed), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
            Cells {
                TextCell(stringResource(Res.string.look_default), kind == Kind.Default) { kind = Kind.Default }
                TextCell(stringResource(Res.string.look_plain), kind == Kind.Plain) { kind = Kind.Plain }
                TextCell(stringResource(if (figuresFirst) Res.string.look_figure else Res.string.look_consonant), kind == Kind.Shape) { kind = Kind.Shape }
            }
            if (kind == Kind.Shape) Cells {
                TextCell(stringResource(Res.string.look_tab_color), part == Part.Color) { part = Part.Color }
                TextCell(stringResource(Res.string.look_tab_shape), part == Part.Shape) { part = Part.Shape }
                TextCell(stringResource(Res.string.look_tab_material), part == Part.Material) { part = Part.Material }
            }
            val showing = if (kind == Kind.Shape) part else Part.Color
            if (kind != Kind.Default) key(showing) {
                Cells {
                    when (showing) {
                        Part.Color -> for (c in LOOK_COLORS) {
                            LookCell(PickleLook("plain", c), stringResource(COLOR_NAMES.getValue(c)), color == c) { color = c }
                        }
                        Part.Shape -> for (s in shapes) {
                            val known = FIGURE_NAMES[s]
                            val name = if (known != null) stringResource(known) else s
                            LookCell(PickleLook("shape", color, s, material), stringResource(Res.string.look_shape_named, name), shape == s) { shape = s }
                        }
                        Part.Material -> for (m in LOOK_MATERIALS) {
                            LookCell(PickleLook("shape", color, shape, m), stringResource(Res.string.look_material_named, stringResource(MATERIAL_NAMES.getValue(m))), material == m) { material = m }
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Cells(content: @Composable () -> Unit) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) { content() }
}

@Composable
private fun Cell(selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, content: @Composable BoxScope.() -> Unit) {
    val line = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant
    Box(
        modifier.sizeIn(minWidth = PickleTheme.sizes.touchTarget, minHeight = PickleTheme.sizes.touchTarget)
            .border(if (selected) PickleTheme.sizes.askBorder else PickleTheme.sizes.divider, line, PickleTheme.shapes.pill)
            .selectable(selected = selected, role = Role.RadioButton, onClick = onClick)
            .padding(PickleTheme.spacing.sm),
        Alignment.Center,
    ) { content() }
}

@Composable
private fun TextCell(label: String, selected: Boolean, onClick: () -> Unit) {
    Cell(selected, onClick) { Text(if (selected) "✓ $label" else label, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurface) }
}

/** 그림 칸. 읽을 이름은 [name] 이고, 고른 칸은 테두리와 체크로 보인다. */
@Composable
private fun LookCell(look: PickleLook, name: String, selected: Boolean, onClick: () -> Unit) {
    Cell(selected, onClick, Modifier.semantics { contentDescription = name }) {
        CompositionLocalProvider(LocalPickleLook provides look) { PickleDisc(PickleTheme.sizes.avatar) }
        if (selected) Text("✓", Modifier.align(Alignment.BottomEnd).clearAndSetSemantics {}, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurface)
    }
}
