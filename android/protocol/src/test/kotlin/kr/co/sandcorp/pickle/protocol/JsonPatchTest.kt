package kr.co.sandcorp.pickle.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.jsonArray
import org.junit.Assert.assertEquals
import org.junit.Test

class JsonPatchTest {
    private fun json(s: String): JsonElement = Json.parseToJsonElement(s)
    private fun patch(doc: String, ops: String): JsonElement = JsonPatch.apply(json(doc), json(ops).jsonArray)

    @Test
    fun 값을_바꾸고_더하고_지운다() {
        assertEquals(
            json("""{"status":"running","title":"t","steps":[{"id":1}]}"""),
            patch(
                """{"status":"queued","gone":1,"steps":[]}""",
                """[{"op":"replace","path":"/status","value":"running"},{"op":"remove","path":"/gone"},{"op":"add","path":"/title","value":"t"},{"op":"add","path":"/steps/-","value":{"id":1}}]""",
            ),
        )
    }

    @Test
    fun 배열_안쪽_값과_이스케이프된_키() {
        assertEquals(
            json("""{"steps":[{"label":"a"},{"label":"B","done":true}],"a/b":2}"""),
            patch(
                """{"steps":[{"label":"a"},{"label":"b"}],"a/b":1}""",
                """[{"op":"replace","path":"/steps/1/label","value":"B"},{"op":"add","path":"/steps/1/done","value":true},{"op":"replace","path":"/a~1b","value":2}]""",
            ),
        )
    }

    @Test
    fun 맞지_않는_연산은_그것만_건너뛴다() {
        assertEquals(
            json("""{"status":"done"}"""),
            patch(
                """{"status":"x"}""",
                """[{"op":"replace","path":"/nope/deep","value":1},{"op":"remove","path":"/steps/3"},{"op":"move","path":"/a"},{"op":"replace","path":"/status","value":"done"},"junk"]""",
            ),
        )
    }

    @Test
    fun 원본은_바뀌지_않는다() {
        val doc = json("""{"a":[1]}""")
        JsonPatch.apply(doc, JsonArray(json("""[{"op":"add","path":"/a/-","value":2}]""").jsonArray))
        assertEquals(json("""{"a":[1]}"""), doc)
    }
}
