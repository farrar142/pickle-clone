package app.pickleclone

import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.pickleHttpClient
import app.pickleclone.vault.VaultApi
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.TimeUnit

class VaultApiTransportTest {
    @Test
    fun 서버가_준_id_는_경로_한_조각이다() = runBlocking {
        val fake = FakeServer()
        VaultApi(fake.baseUrl).deleteItem("t", "a/b c")
        assertEquals("/v1/vault/items/a%2Fb%20c", fake.requests.single().path)
        fake.shutdown()
    }

    @Test
    fun 입력_카드의_답만_서버가_붙드는_동안_기다린다() = runBlocking {
        val fake = FakeServer()
        fake.handler = { MockResponse().setBody("{}").setHeadersDelay(500, TimeUnit.MILLISECONDS) }
        val api = VaultApi(fake.baseUrl, pickleHttpClient(socketTimeoutMillis = 200))
        assertTrue(api.dismiss("t", "r1", "x") is ApiResult.Ok)
        assertTrue(api.deleteItem("t", "i1") is ApiResult.NetworkError)
        fake.shutdown()
    }
}
