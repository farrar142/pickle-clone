package kr.co.sandcorp.pickle.protocol

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

class ContactsApiTest {
    private lateinit var server: MockWebServer
    private lateinit var api: ContactsApi

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        val store = InMemorySessionStore().apply { save(StoredSession("a1", "r1", "u1")) }
        val url = server.url("/").toString()
        api = ContactsApi(url, SessionManager(PickleApi(url), store))
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    private fun answer(body: String, code: Int = 200) =
        server.enqueue(MockResponse().setResponseCode(code).setHeader("content-type", "application/json").setBody(body))

    private fun sent(): String = server.takeRequest().let { "${it.method} ${it.path} ${it.body.readUtf8()}".trim() }

    @Test
    fun 연락처_목록과_items_로_싸인_목록() = runBlocking {
        answer("""{"contacts":[{"id":"c1","alias":"민지","level":"close","note":"","muted":true}],"inboxCount":2}""")
        answer("""{"items":[{"id":"b1","name":"민지"}]}""")
        answer("""{"facts":[{"id":"f1","text":"고양이","category":"hobby","minLevel":"acquaintance"}]}""")
        assertEquals(Contacts(listOf(Contact("c1", "민지", "close", muted = true)), 2), (api.contacts() as ApiResult.Ok).value)
        assertEquals(listOf(BlockedPerson("b1", "민지")), (api.blocks() as ApiResult.Ok).value)
        assertEquals("f1", (api.facts() as ApiResult.Ok).value.single().id)
        assertEquals("GET /v1/contacts", sent())
        assertEquals("GET /v1/blocks", sent())
        assertEquals("GET /v1/facts", sent())
    }

    @Test
    fun 바꾸는_호출은_준_값만_보낸다() = runBlocking {
        repeat(3) { answer("{}") }
        answer("", 204)
        api.update("c1", muted = false)
        api.block("c1")
        api.add("AB12")
        api.delete("c1")
        assertEquals("""PATCH /v1/contacts/c1 {"muted":false}""", sent())
        assertEquals("""POST /v1/blocks {"contact":"c1"}""", sent())
        assertEquals("""POST /v1/contacts {"contactId":"AB12"}""", sent())
        assertEquals("DELETE /v1/contacts/c1", sent())
    }
}
