package app.pickleclone.designsystem

import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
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
        drawMaterial(look.material, s)
        canvas.restore()
    }
    for (x in listOf(0.38f, 0.62f)) {
        drawCircle(LookLight, s * 0.09f, Offset(s * x, s * 0.45f))
        drawCircle(LookDark, s * 0.045f, Offset(s * x, s * 0.465f))
    }
}

/** 재질은 몸 위에만 얹는다(`SrcAtop`). */
private fun DrawScope.drawMaterial(material: String?, s: Float) {
    fun spot(color: Color, x: Float, y: Float, r: Float, alpha: Float) = drawCircle(color, s * r, Offset(s * x, s * y), alpha = alpha, blendMode = BlendMode.SrcAtop)
    fun oval(color: Color, x: Float, y: Float, w: Float, h: Float, alpha: Float) = drawOval(color, Offset(s * x, s * y), Size(s * w, s * h), alpha = alpha, blendMode = BlendMode.SrcAtop)
    fun stroke(color: Color, x1: Float, y1: Float, x2: Float, y2: Float, w: Float, alpha: Float) =
        drawLine(color, Offset(s * x1, s * y1), Offset(s * x2, s * y2), s * w, cap = StrokeCap.Round, alpha = alpha, blendMode = BlendMode.SrcAtop)
    fun wash(brush: Brush) = drawRect(brush, size = Size(s, s), blendMode = BlendMode.SrcAtop)
    when (material) {
        "jelly" -> oval(LookLight, 0.05f, 0.05f, 0.6f, 0.35f, 0.35f)
        "knit" -> for (row in 0 until 9) for (col in 0 until 9) {
            val x = col / 9f
            val y = row / 9f
            val d = 1 / 18f
            stroke(LookDark, x, y, x + d, y + d, 0.012f, 0.3f)
            stroke(LookDark, x + d, y + d, x + d * 2, y, 0.012f, 0.3f)
        }
        "dots" -> for (row in 0 until 6) for (col in 0 until 6) {
            spot(LookLight, (col + if (row % 2 == 0) 0.25f else 0.75f) / 6f, (row + 0.5f) / 6f, 0.028f, 0.55f)
        }
        // 고무찰흙: 아래가 눌린 그늘과 손자국.
        "clay" -> {
            wash(Brush.verticalGradient(0.55f to Color.Transparent, 1f to LookDark.copy(alpha = 0.35f), startY = 0f, endY = s))
            oval(LookDark, 0.16f, 0.62f, 0.18f, 0.1f, 0.18f)
            oval(LookDark, 0.64f, 0.22f, 0.14f, 0.09f, 0.18f)
            oval(LookLight, 0.2f, 0.14f, 0.24f, 0.12f, 0.2f)
        }
        // 금속: 밝고 어두운 띠.
        "metal" -> wash(
            Brush.linearGradient(
                0f to LookDark.copy(alpha = 0.35f), 0.3f to LookLight.copy(alpha = 0.65f), 0.45f to Color.Transparent,
                0.62f to LookDark.copy(alpha = 0.3f), 0.78f to LookLight.copy(alpha = 0.45f), 1f to LookDark.copy(alpha = 0.3f),
                start = Offset(0f, 0f), end = Offset(s, s),
            ),
        )
        // 솜털: 잘고 짧은 털.
        "fuzz" -> for (row in 0 until 14) for (col in 0 until 14) {
            val x = (col + if (row % 2 == 0) 0.2f else 0.7f) / 14f
            val y = (row + 0.3f) / 14f
            val lean = ((row * 7 + col * 3) % 5 - 2) * 0.01f
            stroke(if ((row + col) % 2 == 0) LookLight else LookDark, x, y, x + lean, y + 0.035f, 0.008f, 0.3f)
        }
        // 울: 곱슬한 고리.
        "wool" -> for (row in 0 until 7) for (col in 0 until 7) {
            val x = (col + if (row % 2 == 0) 0.25f else 0.75f) / 7f
            val y = (row + 0.5f) / 7f
            drawArc(LookLight, 150f, 260f, false, Offset(s * (x - 0.05f), s * (y - 0.05f)), Size(s * 0.1f, s * 0.1f), 0.45f, Stroke(s * 0.018f, cap = StrokeCap.Round), blendMode = BlendMode.SrcAtop)
        }
        // 풍선: 팽팽한 반사광.
        "balloon" -> {
            wash(Brush.radialGradient(0.5f to Color.Transparent, 1f to LookDark.copy(alpha = 0.35f), center = Offset(s * 0.4f, s * 0.35f), radius = s * 0.75f))
            oval(LookLight, 0.18f, 0.12f, 0.2f, 0.32f, 0.6f)
            spot(LookLight, 0.24f, 0.54f, 0.035f, 0.6f)
        }
        // 발광: 안에서 밝아지는 빛.
        "glow" -> wash(Brush.radialGradient(0f to LookLight.copy(alpha = 0.85f), 0.45f to LookLight.copy(alpha = 0.35f), 1f to Color.Transparent, center = Offset(s * 0.5f, s * 0.55f), radius = s * 0.6f))
        // 얼음: 서리와 금.
        "ice" -> {
            wash(Brush.linearGradient(0f to LookLight.copy(alpha = 0.7f), 0.55f to LookLight.copy(alpha = 0.15f), 1f to LookLight.copy(alpha = 0.45f), start = Offset(0f, 0f), end = Offset(s, s)))
            stroke(LookLight, 0.1f, 0.68f, 0.34f, 0.8f, 0.012f, 0.9f)
            stroke(LookLight, 0.34f, 0.8f, 0.42f, 0.96f, 0.012f, 0.9f)
            stroke(LookLight, 0.34f, 0.8f, 0.56f, 0.76f, 0.012f, 0.9f)
            stroke(LookLight, 0.68f, 0.06f, 0.74f, 0.28f, 0.012f, 0.9f)
            stroke(LookLight, 0.74f, 0.28f, 0.94f, 0.34f, 0.012f, 0.9f)
        }
        // 보석: 깎은 면.
        "gem" -> for (row in 0 until 4) for (col in 0 until 4) {
            val x = col / 4f
            val y = row / 4f
            val d = 0.25f
            fun face(color: Color, alpha: Float, ax: Float, ay: Float, bx: Float, by: Float, cx: Float, cy: Float) =
                drawPath(polyline(listOf(ax to ay, bx to by, cx to cy), s).apply { close() }, color, alpha = alpha, blendMode = BlendMode.SrcAtop)
            face(LookLight, if ((row + col) % 2 == 0) 0.55f else 0.2f, x, y, x + d, y, x, y + d)
            face(LookDark, if ((row + col) % 2 == 0) 0.15f else 0.35f, x + d, y, x + d, y + d, x, y + d)
        }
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

private fun DrawScope.drawFigure(shape: String?, color: Color, s: Float) {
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
