package kr.co.sandcorp.pickle.interpreter

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.time.Instant

class BundleFixturesTest {
    private fun check(cases: List<kotlinx.serialization.json.JsonObject>, bundleOf: (kotlinx.serialization.json.JsonObject) -> Bundle): List<String> =
        cases.also { assertTrue("번들 시험 건수", it.size >= 5) }.mapNotNull { c ->
            val bundle = bundleOf(c)
            val state = c.getValue("state").toValue()
            val now = c.getValue("now").jsonPrimitive.content
            val got = resolveBundle(bundle, state, now)?.toValue()
            val expect = c.getValue("expect").let { if (it is JsonNull) null else it.toValue() }
            if (got != expect) "${c.name()}:\n  기대 $expect\n  실제 $got" else null
        }

    @Test
    fun 번들_풀기_경계_전부() {
        val failures = check(Fixtures.json("bundles/resolve.cases.json").cases()) {
            parseBundle(it.getValue("bundle").toString())!!
        }
        if (failures.isNotEmpty()) fail(failures.joinToString("\n"))
    }

    @Test
    fun 작업_카드는_상태별로_의도한_트리를_낸다() {
        val doc = Fixtures.json("bundles/task-card.cases.json")
        val bundle = parseBundle(Fixtures.text("bundles/" + doc.getValue("bundle").jsonPrimitive.content))!!
        val failures = check(doc.cases()) { bundle }
        if (failures.isNotEmpty()) fail(failures.joinToString("\n"))
    }

    @Test
    fun 허락_카드와_작업_카드_2판은_서버와_같은_트리를_낸다() {
        for (name in listOf("permission-card", "task-card-2", "task-card-3", "task-card-4", "task-card-5", "vault-card", "takeover-card")) {
            val doc = Fixtures.json("bundles/$name.cases.json")
            val bundle = parseBundle(Fixtures.text("bundles/" + doc.getValue("bundle").jsonPrimitive.content))!!
            val failures = check(doc.cases()) { c -> c["bundle"]?.let { parseBundle(it.toString())!! } ?: bundle }
            if (failures.isNotEmpty()) fail(failures.joinToString("\n"))
        }
    }

    @Test
    fun 서버가_거부하는_번들도_앱을_죽이지_않는다() {
        val doc = Fixtures.json("bundles/invalid.cases.json")
        for (key in listOf("invalid", "valid")) {
            for (c in doc.cases(key)) {
                val bundle = parseBundle(c.getValue("bundle").toString()) ?: continue
                resolveBundle(bundle, Value.Obj(emptyMap()), "2026-12-21T04:00:00.000Z")
            }
        }
    }

    @Test
    fun 피클_대화_카드의_단추에서_동작을_읽는다() {
        val doc = Fixtures.json("bundles/peer-card.cases.json")
        val bundle = parseBundle(Fixtures.text("bundles/peer-card.bundle.json"))!!
        val c = doc.cases().first { it.str("name") == "약속 확인" }
        val tree = resolveBundle(bundle, c.getValue("state").toValue(), c.str("now"))!!
        fun all(n: ResolvedNode): List<ResolvedNode> = listOf(n) + n.children.orEmpty().flatMap(::all)
        assertEquals(
            listOf(BundleAction.AnswerPeer("p1", 2, true), BundleAction.AnswerPeer("p1", 2, false), BundleAction.OpenPeer("e1")),
            all(tree).mapNotNull { it.action() },
        )
    }

    @Test
    fun 읽을_수_없는_문서는_null() {
        assertEquals(null, parseBundle("not json"))
        assertEquals(null, parseBundle("[1]"))
    }

    @Test
    fun now_보정_전부() {
        val doc = Fixtures.json("clock.json")
        for (c in doc.cases()) {
            val clock = ServerClock.parse(c.str("serverTime"), c.str("deviceAtHello"))
            assertEquals(c.name(), c.str("expectNow"), clock.nowString(Instant.parse(c.str("deviceNow"))))
        }
    }

    @Test
    fun 보정한_now_로_경과를_계산한다() {
        val c = Fixtures.json("clock.json").getValue("withExpression").jsonObject
        val clock = ServerClock.parse(c.str("serverTime"), c.str("deviceAtHello"))
        val now = clock.nowString(Instant.parse(c.str("deviceNow")))
        val scope = mapOf(
            "state" to Value.Obj(mapOf("startedAt" to Value.Str(c.str("startedAt")))),
            "now" to Value.Str(now),
        )
        assertEquals(Value.Str(c.str("expect")), evaluate(parseExpression(c.str("expr")), scope))
    }

    private fun kotlinx.serialization.json.JsonObject.str(key: String) = getValue(key).jsonPrimitive.content
}
