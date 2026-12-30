package app.pickleclone.designsystem

import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import app.pickleclone.protocol.PickleLook
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/** 내 피클의 모습. null 이면 기본(지금의 피클 그림)이다. */
val LocalPickleLook = staticCompositionLocalOf<PickleLook?> { null }

/** 위젯에 넘길 그림. */
fun pickleLookPng(look: PickleLook, sizePx: Int = 512): ByteArray {
    val bitmap = ImageBitmap(sizePx, sizePx)
    val size = Size(sizePx.toFloat(), sizePx.toFloat())
    CanvasDrawScope().draw(Density(1f), LayoutDirection.Ltr, Canvas(bitmap), size) { drawPickleLook(look) }
    return bitmap.encodePng()
}

internal expect fun ImageBitmap.encodePng(): ByteArray

/** 그림 영역의 짧은 변에 맞춰 그린다. 모르는 값은 초록·동글·민무늬로 본다. */
fun DrawScope.drawPickleLook(look: PickleLook) {
    val s = size.minDimension
    val color = LookPalette[look.color] ?: LookPalette.getValue("green")
    if (look.kind != "shape") {
        drawCircle(color, s / 2, Offset(s / 2, s / 2))
        return
    }
    drawIntoCanvas { canvas ->
        canvas.saveLayer(Rect(0f, 0f, s, s), Paint())
        val strokes = CONSONANTS[look.shape]
        if (strokes != null) {
            val stroke = Stroke(s * 0.2f, cap = StrokeCap.Round, join = StrokeJoin.Round)
            for (line in strokes) drawPath(polyline(line, s), color, style = stroke)
        } else {
            drawFigure(look.shape, color, s)
        }
        // 재질은 몸 위에만 얹는다.
        when (look.material) {
            "jelly" -> drawOval(LookLight, Offset(s * 0.05f, s * 0.05f), Size(s * 0.6f, s * 0.35f), alpha = 0.35f, blendMode = BlendMode.SrcAtop)
            "knit" -> for (row in 0 until 9) for (col in 0 until 9) {
                val x = s * col / 9f
                val y = s * row / 9f
                val d = s / 18f
                val w = s * 0.012f
                drawLine(LookDark, Offset(x, y), Offset(x + d, y + d), w, alpha = 0.3f, blendMode = BlendMode.SrcAtop)
                drawLine(LookDark, Offset(x + d, y + d), Offset(x + d * 2, y), w, alpha = 0.3f, blendMode = BlendMode.SrcAtop)
            }
            "dots" -> for (row in 0 until 6) for (col in 0 until 6) {
                val x = s * (col + if (row % 2 == 0) 0.25f else 0.75f) / 6f
                drawCircle(LookLight, s * 0.028f, Offset(x, s * (row + 0.5f) / 6f), alpha = 0.55f, blendMode = BlendMode.SrcAtop)
            }
        }
        canvas.restore()
    }
    for (x in listOf(0.38f, 0.62f)) {
        drawCircle(LookLight, s * 0.09f, Offset(s * x, s * 0.45f))
        drawCircle(LookDark, s * 0.045f, Offset(s * x, s * 0.465f))
    }
}

private fun polyline(points: List<Pair<Float, Float>>, s: Float) = Path().apply {
    points.forEachIndexed { i, (x, y) -> if (i == 0) moveTo(x * s, y * s) else lineTo(x * s, y * s) }
}

private fun line(vararg v: Float) = v.toList().chunked(2) { it[0] to it[1] }

private val RING = (0..32).map { i -> (0.5 + 0.34 * cos(2 * PI * i / 32)).toFloat() to (0.5 + 0.34 * sin(2 * PI * i / 32)).toFloat() }
private val SMALL_RING = RING.map { (x, y) -> (0.5f + (x - 0.5f) * 0.85f) to (0.6f + (y - 0.5f) * 0.85f) }
private const val A = 0.15f
private const val B = 0.85f

/** 자음마다 획. 좌표는 0..1 이다. */
private val CONSONANTS: Map<String, List<List<Pair<Float, Float>>>> = mapOf(
    "ㄱ" to listOf(line(A, A, B, A, B, B)),
    "ㄴ" to listOf(line(A, A, A, B, B, B)),
    "ㄷ" to listOf(line(B, A, A, A, A, B, B, B)),
    "ㄹ" to listOf(line(A, A, B, A, B, 0.5f, A, 0.5f, A, B, B, B)),
    "ㅁ" to listOf(line(A, A, B, A, B, B, A, B, A, A)),
    "ㅂ" to listOf(line(A, A, A, B, B, B, B, A), line(A, 0.5f, B, 0.5f)),
    "ㅅ" to listOf(line(A, B, 0.5f, A, B, B)),
    "ㅇ" to listOf(RING),
    "ㅈ" to listOf(line(A, A, B, A), line(A, B, 0.5f, 0.3f, B, B)),
    "ㅊ" to listOf(line(0.4f, 0.1f, 0.6f, 0.1f), line(A, 0.32f, B, 0.32f), line(A, B, 0.5f, 0.42f, B, B)),
    "ㅋ" to listOf(line(A, A, B, A, B, B), line(A, 0.5f, B, 0.5f)),
    "ㅌ" to listOf(line(B, A, A, A, A, B, B, B), line(A, 0.5f, B, 0.5f)),
    "ㅍ" to listOf(line(A, A, B, A), line(A, B, B, B), line(0.33f, A, 0.33f, B), line(0.67f, A, 0.67f, B)),
    "ㅎ" to listOf(line(0.4f, 0.1f, 0.6f, 0.1f), line(A, 0.27f, B, 0.27f), SMALL_RING),
)

private fun DrawScope.drawFigure(shape: String?, color: androidx.compose.ui.graphics.Color, s: Float) {
    fun oval(x: Float, y: Float, r: Float) = drawCircle(color, s * r, Offset(s * x, s * y))
    fun path(build: Path.() -> Unit) = drawPath(Path().apply(build), color)
    fun Path.curve(ax: Float, ay: Float, bx: Float, by: Float, x: Float, y: Float) = cubicTo(ax * s, ay * s, bx * s, by * s, x * s, y * s)
    when (shape) {
        "drop" -> path {
            moveTo(s * 0.5f, s * 0.04f)
            curve(0.65f, 0.22f, 0.88f, 0.42f, 0.88f, 0.6f)
            curve(0.88f, 1.08f, 0.12f, 1.08f, 0.12f, 0.6f)
            curve(0.12f, 0.42f, 0.35f, 0.22f, 0.5f, 0.04f)
        }
        "bean" -> path {
            moveTo(s * 0.3f, s * 0.08f)
            curve(0.7f, -0.02f, 0.95f, 0.3f, 0.93f, 0.6f)
            curve(0.9f, 1.02f, 0.3f, 1.04f, 0.14f, 0.78f)
            curve(0.04f, 0.6f, 0.26f, 0.54f, 0.18f, 0.38f)
            curve(0.1f, 0.24f, 0.14f, 0.12f, 0.3f, 0.08f)
        }
        "cloud" -> {
            oval(0.28f, 0.58f, 0.24f)
            oval(0.5f, 0.4f, 0.28f)
            oval(0.74f, 0.58f, 0.23f)
            drawRoundRect(color, Offset(s * 0.2f, s * 0.5f), Size(s * 0.62f, s * 0.32f), CornerRadius(s * 0.16f))
        }
        "star" -> path {
            for (i in 0 until 10) {
                val r = if (i % 2 == 0) 0.52 else 0.29
                val angle = -PI / 2 + i * PI / 5
                val x = (0.5 + r * cos(angle)).toFloat() * s
                val y = (0.53 + r * sin(angle)).toFloat() * s
                if (i == 0) moveTo(x, y) else lineTo(x, y)
            }
            close()
        }
        "heart" -> path {
            moveTo(s * 0.5f, s * 0.94f)
            curve(-0.14f, 0.54f, 0.06f, 0.06f, 0.3f, 0.08f)
            curve(0.4f, 0.09f, 0.48f, 0.16f, 0.5f, 0.24f)
            curve(0.52f, 0.16f, 0.6f, 0.09f, 0.7f, 0.08f)
            curve(0.94f, 0.06f, 1.14f, 0.54f, 0.5f, 0.94f)
        }
        "square" -> drawRoundRect(color, Offset(s * 0.08f, s * 0.08f), Size(s * 0.84f, s * 0.84f), CornerRadius(s * 0.16f))
        "flower" -> {
            for (i in 0 until 6) oval((0.5 + 0.27 * cos(i * PI / 3)).toFloat(), (0.5 + 0.27 * sin(i * PI / 3)).toFloat(), 0.2f)
            oval(0.5f, 0.5f, 0.3f)
        }
        else -> oval(0.5f, 0.5f, 0.47f)
    }
}
