package app.pickleclone.designsystem

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * designsystem 밖의 화면 코드가 색·크기·글꼴·모양을 직접 쓰지 못하게 한다.
 * 값은 MaterialTheme.colorScheme/typography/shapes 와 PickleTheme.spacing/sizes/colors/shapes 에서 읽는다.
 */
class TokenOnlyTest {
    private val rules: List<Pair<Regex, String>> = listOf(
        Regex("""\bColor\(\s*(0x|\d)""") to "색은 MaterialTheme.colorScheme 이나 PickleTheme.colors 로",
        Regex("""\bColor\.(Red|Blue|Green|Black|White|Gray|LightGray|DarkGray|Yellow|Cyan|Magenta)\b""") to "색은 MaterialTheme.colorScheme 이나 PickleTheme.colors 로",
        Regex("""(?<![\w.])(?!0\.dp\b)\d+(\.\d+)?f?\.(dp|sp|em)\b""") to "크기는 PickleTheme.spacing·sizes 나 typography 로",
        Regex("""\bFontWeight\.|\bFontFamily\.|\bfontSize\s*=|\bTextStyle\(""") to "글꼴은 MaterialTheme.typography 로",
        Regex("""\b(RoundedCornerShape|CutCornerShape)\(""") to "모양은 MaterialTheme.shapes 나 PickleTheme.shapes 로",
        Regex("""\bMaterialTheme\s*[({]""") to "테마는 PickleTheme { } 로 씌운다",
        Regex("""\b(lightColorScheme|darkColorScheme|dynamicLightColorScheme|dynamicDarkColorScheme)\(""") to "색 배합은 designsystem 에만",
        // 아이콘 벡터는 검정으로 칠해져 있다. Image 로 그리면 다크 모드에서 묻힌다(리뷰 F6).
        Regex("""\bImage\(\s*painterResource\(\s*(PickleIcons|t\.icon|Res\.drawable\.ic_)""") to "아이콘은 Icon(…, tint = 토큰) 으로",
    )

    private fun violations(name: String, text: String): List<String> =
        text.lineSequence().withIndex().flatMap { (i, line) ->
            val code = line.substringBefore("//")
            rules.filter { (re, _) -> re.containsMatchIn(code) }.map { (_, why) -> "$name:${i + 1}: $why — ${line.trim()}" }
        }.toList()

    @Test
    fun 화면_코드는_토큰만_쓴다() {
        val root = File(System.getProperty("pickle.androidDir") ?: error("pickle.androidDir 없음"))
        val files = root.listFiles().orEmpty()
            .filter { it.isDirectory && it.name != "designsystem" && File(it, "build.gradle.kts").exists() }
            .flatMap { module -> listOf("main", "debug", "commonMain", "androidMain", "iosMain").map { File(module, "src/$it") } }
            .filter { it.isDirectory }
            .flatMap { dir -> dir.walkTopDown().filter { it.extension == "kt" }.toList() }
        // 소스 폴더가 바뀌어 모듈이 검사에서 조용히 빠지지 않게 한다.
        for (module in listOf("app", "interpreter", "ui")) {
            assertTrue("검사할 파일이 없다: $module", files.any { it.relativeTo(root).path.startsWith(module + File.separator) })
        }
        val found = files.flatMap { violations(it.relativeTo(root).path, it.readText()) }
        assertEquals("토큰 대신 직접 쓴 값:\n" + found.joinToString("\n"), emptyList<String>(), found)
    }

    @Test
    fun 규칙이_잡는_것과_넘기는_것() {
        val bad = """
            Text("a", color = Color(0xFF00FF00))
            Box(Modifier.padding(16.dp).size(24.dp))
            Text("a", fontSize = 14.sp, fontWeight = FontWeight.Bold)
            Card(shape = RoundedCornerShape(8.dp))
            MaterialTheme { }
            val c = Color.Red
            Image(painterResource(PickleIcons.Menu), null)
        """.trimIndent()
        assertEquals(9, violations("bad", bad).size)

        val ok = """
            Text("a", color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.bodyMedium)
            Box(Modifier.padding(PickleTheme.spacing.lg).size(0.dp))
            Spacer(Modifier.size((node.num("size") ?: 0f).dp))
            Box(Modifier.background(Color.Transparent)) // 16.dp 는 주석
            PickleTheme { }
        """.trimIndent()
        assertEquals(emptyList<String>(), violations("ok", ok))
    }
}
