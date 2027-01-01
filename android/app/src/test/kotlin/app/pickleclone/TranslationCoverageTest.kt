package app.pickleclone

import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

/** 한국어에 있는 화면 글은 모든 화면 언어에도 있어야 한다. */
class TranslationCoverageTest {
    private fun names(dir: File): Set<String> {
        val files = dir.listFiles { f -> f.extension == "xml" }.orEmpty()
        return files.flatMap { file ->
            val nodes = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file).documentElement.childNodes
            (0 until nodes.length).mapNotNull { nodes.item(it) as? org.w3c.dom.Element }
                .filter { it.tagName in setOf("string", "plurals", "string-array") && it.getAttribute("translatable") != "false" }
                .map { it.getAttribute("name") }
        }.toSet()
    }

    private fun missing(res: String, languages: List<String>): Map<String, List<String>> {
        val base = names(File(res, "values"))
        check(base.isNotEmpty()) { "$res 에 글이 없다" }
        return languages.associateWith { (base - names(File(res, "values-$it"))).sorted() }.filterValues { it.isNotEmpty() }
    }

    @Test
    fun `공용 화면 글이 빠짐없다`() {
        assertEquals(emptyMap<String, List<String>>(), missing("../ui/src/commonMain/composeResources", listOf("en", "ja", "zh", "tr")))
    }

    @Test
    fun `안드로이드 앱 글이 빠짐없다`() {
        assertEquals(emptyMap<String, List<String>>(), missing("src/main/res", listOf("en", "ja", "zh-rTW", "tr")))
    }
}
