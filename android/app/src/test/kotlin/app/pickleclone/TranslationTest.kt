package app.pickleclone

import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Test
import org.w3c.dom.Element

/** 다른 언어 문구가 한국어와 같은 이름·같은 자리표시를 갖는지 본다(명세 16 §10). */
class TranslationTest {
    private val android = generateSequence(File("").absoluteFile) { it.parentFile }.first { File(it, "settings.gradle.kts").exists() }
    private val roots = listOf("ui/src/commonMain/composeResources", "designsystem/src/commonMain/composeResources", "app/src/main/res")
    private val placeholder = Regex("%(\\d+\\$)?[sd]")
    private val hangul = Regex("[가-힣]")

    /** 채워지는 중인 언어. 빠진 글은 경고만 한다(#1371). 마지막 문구까지 들어오면 비운다. */
    private val filling = setOf("zh", "tr")
    private val newline = Regex("\\\\n|\n")

    /** Compose 문구의 번체는 `values-zh`, 안드로이드 문구는 `values-zh-rTW` 다. */
    private fun folder(root: String, language: String) = if (language == "zh" && root == "app/src/main/res") "values-zh-rTW" else "values-$language"

    /** 한국어 조사 자리는 다른 언어에 없다. */
    private val particles = mapOf("setting_in_progress" to "%2\$s", "connect_footer_body" to "%2\$s")

    /** 이름(복수형·배열은 항목까지) → 글. */
    private fun read(file: File): Map<String, String> {
        if (!file.exists()) return emptyMap()
        val nodes = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file).documentElement.childNodes
        val out = mutableMapOf<String, String>()
        for (node in (0 until nodes.length).map(nodes::item).filterIsInstance<Element>()) {
            if (node.tagName !in setOf("string", "plurals", "string-array") || node.getAttribute("translatable") == "false") continue
            val name = node.getAttribute("name")
            if (node.tagName == "string") {
                out[name] = node.textContent
                continue
            }
            val items = node.getElementsByTagName("item")
            val texts = (0 until items.length).map { items.item(it) as Element }
            if (node.tagName == "string-array") {
                texts.forEachIndexed { i, item -> out["$name[$i]"] = item.textContent }
            } else {
                out["$name{}"] = texts.first { it.getAttribute("quantity") == "other" }.textContent
            }
        }
        return out
    }

    @Test
    fun `다른 언어는 모든 문구를 같은 자리표시로 갖는다`() {
        val wrong = mutableListOf<String>()
        val missing = mutableListOf<String>()
        for (root in roots) {
            val korean = File(android, "$root/values").listFiles { f -> f.name.startsWith("strings") }.orEmpty()
            for (file in korean) {
                val ko = read(file)
                for (language in listOf("en", "ja", "zh", "tr")) {
                    val other = read(File(android, "$root/${folder(root, language)}/${file.name}"))
                    for ((name, text) in ko) {
                        val translated = other[name]
                        val where = "$language ${file.name} $name"
                        if (translated == null) (if (language in filling) missing else wrong) += "$where 없음"
                        else if (placeholder.findAll(text).map { it.value }.filter { it != particles[name] }.sorted().toList() != placeholder.findAll(translated).map { it.value }.sorted().toList()) wrong += "$where 자리표시"
                        else if (hangul.containsMatchIn(translated)) wrong += "$where 한글"
                        // XML 들여쓰기 줄바꿈이 섞이지 않게 앞뒤를 자른다.
                        else if (language in filling && newline.findAll(text.trim()).count() != newline.findAll(translated.trim()).count()) wrong += "$where 줄바꿈"
                    }
                    (other.keys - ko.keys).forEach { wrong += "$language ${file.name} $it 남음" }
                }
            }
        }
        if (missing.isNotEmpty()) println("경고: 옮기지 않은 문구 ${missing.size}\n" + missing.joinToString("\n"))
        assertEquals("", wrong.take(40).joinToString("\n") + if (wrong.size > 40) "\n… ${wrong.size}" else "")
    }
}
