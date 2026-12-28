package app.pickleclone

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 붙여 넣기 가짜 구현(`app.pickleclone.debug`)은 debug 빌드에만 있다(명세 13). */
class ReleaseSourcesTest {
    private val debugOnly = setOf("debug", "test", "testDebug", "androidTest")

    @Test
    fun `release 에 들어가는 소스에는 debug 전용 코드가 없다`() {
        val sets = File("src").listFiles()!!.filter { it.isDirectory && it.name !in debugOnly }
        assertTrue(sets.any { it.name == "main" })
        val found = sets.flatMap { it.walk().filter { file -> file.extension in setOf("kt", "java", "xml") } }
            .filter { "app.pickleclone.debug" in it.readText() || it.invariantSeparatorsPath.contains("/app/pickleclone/debug/") }
        assertEquals(emptyList<File>(), found)
    }

    @Test
    fun `빌드 설정이 debug 소스를 다른 빌드에 더하지 않는다`() {
        assertEquals(false, "src/debug" in File("build.gradle.kts").readText())
    }

    @Test
    fun `붙여 넣기 가짜는 앱의 debug 와 아이폰의 Debug 구성에만 더한다`() {
        val shared = File("../ui/src").listFiles()!!.filter { it.isDirectory && it.name !in setOf("paste", "iosDebug") && !it.name.endsWith("Test") }
        assertTrue(shared.any { it.name == "iosRelease" })
        val found = shared.flatMap { it.walk().filter { file -> file.extension in setOf("kt", "java", "xml") } }
            .filter { "app.pickleclone.debug" in it.readText() }
        assertEquals(emptyList<File>(), found)

        val app = File("build.gradle.kts").readText()
        val appDebug = app.substringAfter("sourceSets {").substringAfter("getByName(\"debug\") {").substringBefore("}")
        assertEquals(1, app.split("src/paste").size - 1)
        assertTrue("src/paste" in appDebug)

        val ui = File("../ui/build.gradle.kts").readText()
        assertTrue("environmentVariable(\"CONFIGURATION\").orNull == \"Debug\"" in ui)
        val debug = ui.substringAfter("if (pasteFake) {").substringBefore("} else {")
        listOf("src/paste", "src/iosDebug").forEach {
            assertEquals(1, ui.split(it).size - 1)
            assertTrue(it in debug)
        }
    }

    @Test
    fun `아이폰의 소프트웨어 폰 키는 Debug 시뮬레이터 빌드에만 있다`() {
        val sources = File("../../iosApp/iosApp").walk().filter { it.extension == "swift" }.toList()
        assertTrue(sources.isNotEmpty())
        val inRelease = sources.filter { "SoftwarePhoneKey" in outsideDebug(it.readText()) }
        assertEquals(emptyList<File>(), inRelease)

        // Release 구성에 DEBUG 가 있으면 위의 `#if` 가 소용없다.
        val release = File("../../iosApp/iosApp.xcodeproj/project.pbxproj").readText()
            .split("isa = XCBuildConfiguration;").drop(1)
            .map { it.substringBefore("name = ") to it.substringAfter("name = ").substringBefore(";") }
            .filter { (_, name) -> name == "Release" }
        assertTrue(release.isNotEmpty())
        assertEquals(emptyList<String>(), release.map { it.first }.filter { "DEBUG" in it })
    }

    /** `#if DEBUG …` 블록을 뺀 나머지. */
    private fun outsideDebug(source: String): String {
        var depth = 0
        return source.lines().filter { line ->
            val text = line.trim()
            when {
                text.startsWith("#if") && (depth > 0 || text.startsWith("#if DEBUG && ") || text == "#if DEBUG") -> { depth++; false }
                text.startsWith("#endif") && depth > 0 -> { depth--; false }
                // `#else` 쪽은 Release 에 들어간다.
                (text.startsWith("#else") || text.startsWith("#elseif")) && depth == 1 -> { depth = 0; false }
                else -> depth == 0
            }
        }.joinToString("\n")
    }
}
