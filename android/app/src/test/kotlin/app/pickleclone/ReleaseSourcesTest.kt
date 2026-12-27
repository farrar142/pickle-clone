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
}
