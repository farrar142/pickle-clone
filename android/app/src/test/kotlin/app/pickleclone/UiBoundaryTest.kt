package app.pickleclone

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 공통 모듈 `ui` 로 옮길 코드가 `app` 에 남을 코드를 참조하지 못하게 한다(명세 13).
 * [STAYS] 밖의 `src/main` 은 모두 옮길 코드다. `app.pickleclone.R` 은 리소스를 화면과 함께 옮기므로 보지 않는다.
 */
class UiBoundaryTest {
    /** `app` 에 남는 파일·폴더(안드로이드 컴포넌트와 어댑터 구현). */
    private val STAYS = listOf(
        "MainActivity.kt",
        "PickleApp.kt",
        "ServerConfig.kt",
        "TimeZoneReport.kt",
        "call/CallService.kt",
        "call/LiveKitCallTransport.kt",
        "push/",
        "scan/",
    )

    private val declaration = Regex(
        """^(?:@[\w.:]+(?:\([^)]*\))?\s+)*""" +
            """(?:(?:public|internal|data|sealed|enum|abstract|open|const|lateinit|suspend|inline|operator|infix|annotation|value|fun(?= interface))\s+)*""" +
            """(?:class|object|interface|fun|val|var|typealias)\s+(?:<[^>]*>\s*)?(?:[\w.<>?]+\.)?(\w+)""",
    )

    private class Source(val path: String, val text: String) {
        val pkg = Regex("""^package\s+([\w.]+)""", RegexOption.MULTILINE).find(text)!!.groupValues[1]
        val code = text.replace(Regex("""/\*.*?\*/""", RegexOption.DOT_MATCHES_ALL)) { m -> m.value.replace(Regex("[^\n]"), "") }
            .lines().map { it.substringBefore("//") }
    }

    private fun violations(staying: List<Source>, moving: List<Source>): List<String> {
        val left = staying.flatMap { s -> s.code.mapNotNull { declaration.find(it)?.let { m -> s.pkg to m.groupValues[1] } } } +
            ("app.pickleclone" to "BuildConfig")
        // 남는 선언이 있는 패키지를 통째로 가져오면 무엇을 쓰는지 알 수 없어 그 import 를 위반으로 센다.
        val wildcards = left.map { (pkg, _) -> "import $pkg.*" to "$pkg.*" }.toMap()
        return moving.flatMap { file ->
            file.code.flatMapIndexed { i, line ->
                listOfNotNull(wildcards[line.trim()]?.let { "${file.path}:${i + 1}: $it — ${line.trim()}" }) + left.filter { (pkg, name) ->
                    // 다른 패키지는 import·전체 이름으로만, 같은 패키지는 이름만으로도 닿는다.
                    Regex("""\b${Regex.escape("$pkg.$name")}\b""").containsMatchIn(line) ||
                        (file.pkg == pkg && !line.startsWith("import ") && Regex("""(?<![\w.])$name\b""").containsMatchIn(line))
                }.map { (_, name) -> "${file.path}:${i + 1}: $name — ${file.text.lines()[i].trim()}" }
            }
        }
    }

    @Test
    fun 옮길_코드는_app_에_남을_코드를_참조하지_않는다() {
        val root = File("src/main/kotlin/app/pickleclone")
        val sources = root.walkTopDown().filter { it.extension == "kt" }.map { Source(it.relativeTo(root).path, it.readText()) }.toList()
        val (staying, moving) = sources.partition { s -> STAYS.any { if (it.endsWith("/")) s.path.startsWith(it) else s.path == it } }
        // 파일 이름이 바뀌면 목록도 고친다.
        assertEquals(STAYS.toSet(), staying.map { s -> STAYS.first { s.path.startsWith(it) } }.toSet())
        assertTrue(moving.isNotEmpty())
        val found = violations(staying, moving)
        assertEquals("app 에 남을 코드를 참조한 곳:\n" + found.joinToString("\n"), emptyList<String>(), found)
    }

    @Test
    fun 규칙이_잡는_것과_넘기는_것() {
        val staying = listOf(
            Source("push/PushNotifier.kt", "package app.pickleclone.push\nclass PushNotifier"),
            Source("MainActivity.kt", "package app.pickleclone\nclass MainActivity"),
            Source("scan/Scanner.kt", "package app.pickleclone.scan\n@Composable fun rememberScanner() = Unit"),
        )
        val bad = Source(
            "Bad.kt",
            "package app.pickleclone\nimport app.pickleclone.push.PushNotifier\nval a = MainActivity::class\nval v = app.pickleclone.BuildConfig.VERSION_NAME",
        )
        assertEquals(3, violations(staying, listOf(bad)).size)
        val hidden = Source(
            "ui/Hidden.kt",
            "package app.pickleclone.ui\nimport app.pickleclone.push.*\nimport app.pickleclone.scan.rememberScanner",
        )
        assertEquals(2, violations(staying, listOf(hidden)).size)
        val ok = Source("ui/Ok.kt", "package app.pickleclone.ui\nimport app.pickleclone.R\n// MainActivity 는 주석\n/** [app.pickleclone.push.PushNotifier] */\nval notifier: Notifier? = null")
        assertEquals(emptyList<String>(), violations(staying, listOf(ok)))
    }
}
