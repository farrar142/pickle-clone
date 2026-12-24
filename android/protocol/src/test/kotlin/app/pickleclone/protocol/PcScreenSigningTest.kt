package app.pickleclone.protocol

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.security.MessageDigest

/** `schema/fixtures/pc/vectors.json` 의 `screen`. 열쇠와 값은 시험용 가짜다. */
class PcScreenSigningTest {
    private val v = Json.parseToJsonElement(File(System.getProperty("pickle.fixtures")!!, "pc/vectors.json").readText()).jsonObject
    private val screen = v.getValue("screen").jsonObject
    private val pcKey = v.getValue("keys").jsonObject.getValue("pcPublicSpki").jsonPrimitive.content

    private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content
    private fun JsonObject.long(name: String) = getValue(name).jsonPrimitive.long
    private fun JsonObject.obj(name: String) = getValue(name).jsonObject

    @Test
    fun 허락_카드의_서명할_글이_벡터와_같다() {
        for (e in screen.getValue("appGrants").jsonArray) {
            val s = e.jsonObject.obj("statement")
            val card = parseScreenCard(s.obj("card")) as AppGrantCard
            assertEquals(e.jsonObject.text("message"), appGrantMessage(AppGrantStatement(s.text("pcId"), card, s.text("nonce"), s.long("expiresAt"))))
        }
    }

    @Test
    fun 보내기_전_카드의_서명할_글이_벡터와_같다() {
        for (e in screen.getValue("acts").jsonArray) {
            val s = e.jsonObject.obj("statement")
            val card = parseScreenCard(s.obj("card")) as ScreenActCard
            val statement = ScreenActStatement(
                s.text("pcId"), s.text("taskId"), s.long("seq"), s.text("tool"), s.text("inputHash"),
                s.getValue("reasons").jsonArray.map { it.jsonPrimitive.content }, card, s.text("nonce"), s.long("expiresAt"),
            )
            assertEquals(e.jsonObject.text("message"), screenActMessage(statement))
        }
    }

    @Test
    fun 거두기의_답은_PC_서명만_받는다() {
        val o = screen.obj("revoke")
        val message = appRevokeMessage(o.text("pcId"), o.text("appId"), o.text("nonce"))
        assertEquals(o.text("message"), message)
        assertTrue(verifiedByPc(pcKey, message, o.text("signature")))
        assertFalse(verifiedByPc(pcKey, "$message ", o.text("signature")))
        assertFalse(verifiedByPc("PCKEY", message, o.text("signature")))
    }

    @Test
    fun 모르는_종류나_꼴이_다른_카드는_읽지_않는다() {
        assertNull(parseScreenCard(JsonObject(mapOf("kind" to JsonPrimitive("screen-new")))))
        val grant = screen.getValue("appGrants").jsonArray.first().jsonObject.obj("statement").obj("card")
        assertNull(parseScreenCard(JsonObject(grant - "publisher")))
    }

    @Test
    fun 목록과_끄기와_그림을_부르고_그림은_해시가_같을_때만_준다() = runTest {
        MockWebServer().use { web ->
            val png = byteArrayOf(1, 2, 3)
            web.enqueue(MockResponse().setBody("""{"online":true,"items":[{"appId":"a1","name":"메모","publisher":"","location":"C:\\memo.exe"}]}"""))
            web.enqueue(MockResponse().setBody("""{"status":"pending"}"""))
            repeat(2) { web.enqueue(MockResponse().setBody(Buffer().write(png))) }
            val url = web.url("/").toString()
            val store = InMemorySessionStore().apply { save(StoredSession("a1", "r1", "u1")) }
            val api = PcsApi(url, SessionManager(PickleApi(url), store))
            assertEquals(listOf(PcApp("a1", "메모", "", "C:\\memo.exe")), (api.apps("pc-1") as ApiResult.Ok).value.items)
            assertEquals("pending", (api.revokeApp("pc-1", "a1", "n1") as ApiResult.Ok).value.status)
            assertEquals("/v1/pcs/pc-1/apps", web.takeRequest().path)
            val delete = web.takeRequest()
            assertEquals("DELETE /v1/pcs/pc-1/apps/a1", "${delete.method} ${delete.path}")
            assertEquals("""{"nonce":"n1"}""", delete.body.readUtf8())
            val sha = base64Url(MessageDigest.getInstance("SHA-256").digest(png))
            val links = PcLinks(api, object : PhoneKey {
                override val publicKey = "PHONE"
                override fun sign(text: String) = text
            }, object : PcStore {
                override fun get(id: String): PcRecord? = null
                override fun put(record: PcRecord) = Unit
                override fun remove(id: String) = Unit
                override fun isEmpty() = true
            }, { null })
            assertArrayEquals(png, links.preview("p1", sha))
            assertNull(links.preview("p1", "다른-해시"))
            // 경로를 바꾸는 id 는 보내지 않는다.
            assertNull(links.preview("../pcs", sha))
            assertEquals(4, web.requestCount)
        }
    }
}
