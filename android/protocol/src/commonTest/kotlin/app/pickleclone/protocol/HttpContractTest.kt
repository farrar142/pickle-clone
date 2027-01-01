package app.pickleclone.protocol

import app.pickleclone.ui.uiLanguage
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.response.respondBytes
import io.ktor.server.response.respondBytesWriter
import io.ktor.server.response.respondText
import io.ktor.utils.io.writeStringUtf8
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** 전송 계약(명세 13): HTTP. 엔진을 바꿔도 같아야 한다. */
class HttpContractTest {
    private val server = ContractServer()

    @AfterTest
    fun tearDown() = server.close()

    private fun api(socketTimeoutMillis: Long = HttpDefaults.SOCKET_TIMEOUT_MILLIS) =
        PickleApi(server.url, pickleHttpClient(socketTimeoutMillis) { "Asia/Seoul" })

    private val me = """{"user":{"id":"u1"},"pickle":null,"onboardingStep":"terms"}"""

    @Test
    fun 시간_제한의_기본값() {
        assertEquals(10_000L, HttpDefaults.CONNECT_TIMEOUT_MILLIS)
        assertEquals(10_000L, HttpDefaults.SOCKET_TIMEOUT_MILLIS)
        assertEquals(20_000L, HttpDefaults.PING_INTERVAL_MILLIS)
    }

    @Test
    fun 다시_붙기_간격() {
        assertEquals(listOf(1000L, 2000L, 4000L, 8000L, 15_000L, 15_000L), (1..6).map(::reconnectDelayMillis))
    }

    @Test
    fun 요청마다_화면_언어를_싣는다() = runBlocking {
        server.handle = { call, _ -> call.json(me) }
        val api = PickleApi(server.url, pickleHttpClient { "Asia/Seoul" })
        try {
            uiLanguage = "ja"
            api.me("t")
            assertEquals("ja", server.next().header("Accept-Language"))
        } finally {
            uiLanguage = "ko"
        }
    }

    @Test
    fun 요청마다_지금의_시간대를_싣는다() = runBlocking {
        var zone = "Asia/Seoul"
        server.handle = { call, _ -> call.json(me) }
        val api = PickleApi(server.url, pickleHttpClient { zone })
        api.me("t")
        assertEquals("Asia/Seoul", server.next().header("X-Time-Zone"))
        zone = "Europe/Paris"
        api.me("t")
        assertEquals("Europe/Paris", server.next().header("X-Time-Zone"))
    }

    @Test
    fun 본문_요청은_JSON_형식과_토큰을_싣는다() = runBlocking {
        server.handle = { call, _ -> call.json("{}") }
        api().answerPhoneQuestion("tok", "c1", "q1", "네")
        val post = server.next()
        assertEquals("POST", post.method)
        assertEquals("/v1/phone-calls/c1/answer", post.uri)
        assertEquals("Bearer tok", post.header("Authorization"))
        assertTrue(post.header("Content-Type")!!.startsWith("application/json"))
        assertEquals("""{"questionId":"q1","text":"네"}""", post.body)

        api().setPickleVoice("tok", "v")
        assertEquals("PUT", server.next().method)
        api().editPhoneCall("tok", "c1", title = "t")
        assertEquals("PATCH", server.next().method)
        api().disconnect("tok", "g1", deleteMemories = true)
        val delete = server.next()
        assertEquals("DELETE", delete.method)
        assertEquals("/v1/connections/g1?memories=delete", delete.uri)
        assertEquals("", delete.body)
    }

    @Test
    fun 오류_본문을_읽는다() = runBlocking {
        server.handle = { call, _ -> call.json("""{"error":{"code":"phone_ended","message":"끝난 전화"}}""", HttpStatusCode.Conflict) }
        val failure = assertIs<ApiResult.Failure>(api().me("t"))
        assertEquals(409, failure.status)
        assertEquals("phone_ended", failure.error?.code)

        server.handle = { call, _ -> call.respondText("<html>bad gateway</html>", ContentType.Text.Html, HttpStatusCode.BadGateway) }
        val gateway = assertIs<ApiResult.Failure>(api().me("t"))
        assertEquals(502, gateway.status)
        assertNull(gateway.error)

        server.handle = { call, _ -> call.json("not json") }
        assertIs<ApiResult.NetworkError>(api().me("t"))
        Unit
    }

    @Test
    fun 서버에_닿지_못하면_네트워크_오류() = runBlocking {
        val dead = api()
        server.close()
        assertIs<ApiResult.NetworkError>(dead.me("t"))
        assertIs<ApiResult.NetworkError>(dead.bundle("card@1"))
        Unit
    }

    @Test
    fun 답이_멈추면_시간_제한으로_끊는다() = runBlocking {
        server.handle = { _, _ -> awaitCancellation() }
        assertIs<ApiResult.NetworkError>(api(socketTimeoutMillis = 200).me("t"))
        Unit
    }

    @Test
    fun 시간_제한은_전체가_아니라_멈춘_시간이다() = runBlocking {
        server.handle = { call, _ ->
            call.respondBytesWriter(ContentType.Application.Json) {
                // 조각 사이는 제한보다 짧고 합은 길다.
                for (part in me.chunked(me.length / 5 + 1)) {
                    delay(100)
                    writeStringUtf8(part)
                    flush()
                }
            }
        }
        assertIs<ApiResult.Ok<*>>(api(socketTimeoutMillis = 350).me("t"))
        Unit
    }

    @Test
    fun 취소는_결과로_바꾸지_않고_그대로_올린다() = runBlocking {
        val arrived = CompletableDeferred<Unit>()
        server.handle = { _, _ ->
            arrived.complete(Unit)
            awaitCancellation()
        }
        var result: Any? = null
        val call = async(Dispatchers.Default) {
            try {
                result = api(socketTimeoutMillis = 500).me("t")
            } catch (e: CancellationException) {
                result = e
                throw e
            }
        }
        arrived.await()
        call.cancelAndJoin()
        assertIs<CancellationException>(result)
        Unit
    }

    @Test
    fun 한_서버에_동시_요청을_묶어_두지_않는다() = runBlocking {
        val release = CompletableDeferred<Unit>()
        server.handle = { call, _ ->
            release.await()
            call.json(me)
        }
        val client = api()
        val calls = (1..12).map { async(Dispatchers.Default) { client.me("t") } }
        repeat(12) { server.next() }
        release.complete(Unit)
        assertTrue(calls.awaitAll().all { it is ApiResult.Ok })
    }

    @Test
    fun 경로의_글자를_그대로_보낸다() = runBlocking {
        server.handle = { call, _ -> call.respondText("x") }
        api().bundle("card@1")
        assertEquals("/v1/bundles/card@1", server.next().uri)
    }

    @Test
    fun 네이버_설정_맡기기를_부탁하고_진행_중인_작업을_읽는다() = runBlocking {
        server.handle = { call, _ -> call.json("""{"taskId":"t1","publicKey":"pk"}""") }
        assertEquals(NaverSetupStarted("t1", "pk"), assertIs<ApiResult.Ok<NaverSetupStarted>>(api().startNaverSetup("tok", "pk", "a1")).value)
        val post = server.next()
        assertEquals("/v1/connections/naver/setup", post.uri)
        assertEquals("""{"publicKey":"pk","actionId":"a1"}""", post.body)

        server.handle = { call, _ -> call.json("""{"email":null,"enc":"e","ct":"c","connectionId":null}""") }
        assertEquals(NaverSetupSealed(enc = "e", ct = "c"), assertIs<ApiResult.Ok<NaverSetupSealed>>(api().naverSetupSealed("tok", "t1")).value)
        assertEquals("/v1/connections/naver/setup/t1", server.next().uri)

        server.handle = { call, _ -> call.json("{}") }
        assertIs<ApiResult.Ok<Unit>>(api().dropNaverSetup("tok", "t1"))
        assertEquals("/v1/connections/naver/setup/t1", server.next().uri)

        server.handle = { call, _ -> call.json("""{"naverSetup":{"taskId":"t1"}}""") }
        assertEquals("t1", assertIs<ApiResult.Ok<Connections>>(api().connections("tok")).value.naverSetup?.taskId)
        // 설정 맡기기를 켜지 않은 서버.
        server.handle = { call, _ -> call.json("{}") }
        assertEquals(null, assertIs<ApiResult.Ok<Connections>>(api().connections("tok")).value.naverSetup)
    }

    @Test
    fun 큰_응답을_받는다() = runBlocking {
        val big = "a".repeat(8 * 1024 * 1024)
        server.handle = { call, _ -> call.respondText(big) }
        val fresh = assertIs<BundleFetch.Fresh>(assertIs<ApiResult.Ok<BundleFetch>>(api().bundle("card@1")).value)
        assertEquals(big.length, fresh.text.length)
    }

    @Test
    fun 큰_본문을_올린다() = runBlocking {
        val big = "b".repeat(8 * 1024 * 1024)
        server.handle = { call, _ -> call.json("{}") }
        val result = api().connectNaver("t", "a@b.c", JsonObject(mapOf("v" to JsonPrimitive(big))), "s", null, null)
        assertIs<ApiResult.Ok<Unit>>(result)
        assertTrue(server.next().body.length > big.length)
    }

    @Test
    fun PC_창_그림은_4MB_를_넘으면_받지_않는다() = runBlocking {
        val store = InMemorySessionStore().apply { save(StoredSession("a", "r", "u1")) }
        val http = pickleHttpClient()
        val pcs = PcsApi(server.url, SessionManager(PickleApi(server.url, http), store), http)
        val image = ByteArray(3 * 1024 * 1024) { it.toByte() }
        server.handle = { call, _ -> call.respondBytes(image) }
        assertContentEquals(image, assertIs<ApiResult.Ok<ByteArray>>(pcs.preview("p1")).value)
        server.handle = { call, _ -> call.respondBytes(ByteArray(4 * 1024 * 1024 + 1)) }
        assertEquals(413, assertIs<ApiResult.Failure>(pcs.preview("p1")).status)
    }

    @Test
    fun 캐시하지_않고_ETag_는_직접_다룬다() = runBlocking {
        server.handle = { call, request ->
            call.response.header(HttpHeaders.CacheControl, "max-age=600")
            call.response.header(HttpHeaders.ETag, "\"v1\"")
            if (request.header("If-None-Match") == "\"v1\"") call.respond(HttpStatusCode.NotModified) else call.respondText("body")
        }
        val fresh = assertIs<BundleFetch.Fresh>(assertIs<ApiResult.Ok<BundleFetch>>(api().bundle("card@1")).value)
        assertEquals("\"v1\"", fresh.etag)
        val client = api()
        client.bundle("card@1")
        client.bundle("card@1")
        repeat(3) { assertNull(server.next().header("If-None-Match")) }
        assertEquals(BundleFetch.NotModified, assertIs<ApiResult.Ok<BundleFetch>>(client.bundle("card@1", "\"v1\"")).value)
    }

    @Test
    fun 리다이렉트를_따른다() = runBlocking {
        server.handle = { call, request ->
            if (request.uri.startsWith("/moved")) {
                call.json(me)
            } else {
                call.response.header(HttpHeaders.Location, "/moved")
                call.respond(if (request.method == "GET") HttpStatusCode.Found else HttpStatusCode.TemporaryRedirect)
            }
        }
        assertIs<ApiResult.Ok<*>>(api().me("t"))
        server.next()
        assertEquals("Bearer t", server.next().header("Authorization"))

        api().answerPhoneQuestion("t", "c1", "q1", "네")
        val first = server.next()
        val second = server.next()
        assertEquals("POST", second.method)
        assertEquals(first.body, second.body)
    }

    @Test
    fun 리다이렉트_301_302_303_의_POST_는_본문_없는_GET_이_된다() = runBlocking {
        for (status in listOf(HttpStatusCode.MovedPermanently, HttpStatusCode.Found, HttpStatusCode.SeeOther)) {
            server.handle = { call, request ->
                if (request.uri == "/moved") {
                    call.json("{}")
                } else {
                    call.response.header(HttpHeaders.Location, "/moved")
                    call.respond(status)
                }
            }
            api().answerPhoneQuestion("t", "c1", "q1", "네")
            assertEquals("POST", server.next().method)
            val second = server.next()
            assertEquals("GET", second.method, "$status")
            assertEquals("", second.body)
        }
    }

    @Test
    fun 리다이렉트_308_은_메서드와_본문을_지킨다() = runBlocking {
        server.handle = { call, request ->
            if (request.uri == "/moved") {
                call.json("{}")
            } else {
                call.response.header(HttpHeaders.Location, "/moved")
                call.respond(HttpStatusCode.PermanentRedirect)
            }
        }
        api().answerPhoneQuestion("t", "c1", "q1", "네")
        val first = server.next()
        val second = server.next()
        assertEquals("POST", second.method)
        assertEquals(first.body, second.body)
    }

    @Test
    fun 다른_서버로_옮기면_인증_헤더를_뺀다() = runBlocking {
        ContractServer().use { other ->
            other.handle = { call, _ -> call.json(me) }
            server.handle = { call, _ ->
                call.response.header(HttpHeaders.Location, "${other.url}moved")
                call.respond(HttpStatusCode.TemporaryRedirect)
            }
            assertIs<ApiResult.Ok<*>>(api().me("t"))
            assertEquals("Bearer t", server.next().header("Authorization"))
            assertNull(other.next().header("Authorization"))
        }
    }
}
