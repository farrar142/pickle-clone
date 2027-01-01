package app.pickleclone

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.interpreter.toValue
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.ConnectFlow
import app.pickleclone.protocol.ConnectRequest
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.ServerEvent
import app.pickleclone.protocol.DeviceContact
import app.pickleclone.protocol.Phonebook
import app.pickleclone.protocol.PhonebookAccess
import app.pickleclone.protocol.PhonebookEntry
import app.pickleclone.protocol.PhonebookNumber
import app.pickleclone.protocol.PhonebookService
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.peer.ContactsUi
import app.pickleclone.ui.peer.LocalContacts
import app.pickleclone.ui.peer.PhonebookPlatform
import app.pickleclone.ui.peer.PhonebookUi
import app.pickleclone.ui.proactive.ConnectOverlay
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.proactive.ProactiveCard
import app.pickleclone.ui.proactive.ProactiveUi
import app.pickleclone.ui.proactive.proactiveCardFor
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

internal class FakePhone(private val answer: PhonebookAccess) : PhonebookPlatform {
    private var granted = PhonebookAccess.None
    override var consented: String? = null
    override var sawAccess = false
    override var synced: String? = null
    override fun access() = granted
    override suspend fun read() = listOf(DeviceContact("1", "민지", listOf(PhonebookNumber("01012345678"))))
    override fun region() = "KR"

    @Composable
    override fun rememberAsk(onAnswer: () -> Unit): () -> Unit = {
        granted = answer
        onAnswer()
    }

    override fun openSettings() = Unit
}

internal class FakePhonebook : PhonebookService {
    val calls = mutableListOf<String>()
    private fun done(call: String): ApiResult<Unit> = ApiResult.Ok(Unit).also { calls += call }
    override suspend fun list() = ApiResult.Ok(Phonebook("u1", items = listOf(PhonebookEntry("e1", "엄마", listOf(PhonebookNumber("01000000000"), PhonebookNumber("0200000000"))))))
    override suspend fun entries(ids: List<String>) = ApiResult.Ok((list() as ApiResult.Ok).value.items)
    override suspend fun startSync(total: Int, partial: Boolean) = ApiResult.Ok("s1").also { calls += "start $total" }
    override suspend fun sendChunk(syncId: String, index: Int, region: String?, contacts: List<DeviceContact>) = ApiResult.Ok(false).also { calls += "chunk" }
    override suspend fun endSync(syncId: String) = done("end")
    override suspend fun disconnect(deviceId: String) = done("disconnect")
    override suspend fun create(name: String, number: String) = done("create $name $number")
    override suspend fun update(id: String, name: String, numbers: List<PhonebookNumber>?) = done("update")
    override suspend fun delete(id: String) = done("delete $id")
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PhonebookScreenTest {
    @get:Rule
    val rule = createComposeRule()

    private val book = FakePhonebook()

    private fun openAdd(answer: PhonebookAccess) {
        val ui = ContactsUi(FakeContacts(), "https://pickle.example.test", phonebook = PhonebookUi(book, FakePhone(answer)))
        rule.setContent {
            PickleTheme { CompositionLocalProvider(LocalContacts provides ui) { ChatHomeScreen("삐뺘", ChatState(), {}, { _, _ -> }, {}) } }
        }
        rule.tab("연락처")
        rule.onNodeWithText("엄마").assertExists()
        // 번호 목록이 있으면 비었다고 하지 않고, 번호가 여럿이면 나머지 수를 적는다.
        rule.onNodeWithText("아직 연락처가 없어요").assertDoesNotExist()
        rule.onNodeWithText("01000000000 외 1").assertExists()
        tap("연락처 추가")
    }

    private fun tap(text: String) = rule.onNodeWithText(text).performClick()
    private fun scrollTap(text: String) = rule.onNodeWithText(text).performScrollTo().performClick()

    @Test
    fun 번호_카드는_식별자로_이름과_번호를_받아_보인다() {
        val ui = ContactsUi(FakeContacts(), "https://pickle.example.test", phonebook = PhonebookUi(book, FakePhone(PhonebookAccess.None)))
        val bundle = parseBundle(java.io.File(System.getProperty("pickle.fixtures"), "bundles/phone-numbers-card.bundle.json").readText())!!
        val state = buildJsonObject {
            put("title", "전화번호")
            putJsonArray("entryIds") { add("e1") }
        }.toValue()
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalContacts provides ui) {
                    proactiveCardFor("phone-numbers-card")!!(ProactiveCard(bundle, state, "2026-01-01T00:00:00.000Z") { true })
                }
            }
        }
        rule.waitForIdle()
        rule.onNodeWithText("엄마").assertExists()
        rule.onNodeWithText("휴대전화 01000000000").assertExists()
        rule.onNodeWithText("직접 추가").assertExists()
    }

    @Test
    fun 동의하고_허락하면_불러온다() {
        openAdd(PhonebookAccess.Granted)
        scrollTap("주소록 연결하기")
        scrollTap("동의하고 연결")
        rule.waitForIdle()
        assertEquals(listOf("start 1", "chunk", "end"), book.calls)
    }

    @Test
    fun 채팅의_연결_카드에서_연_화면에서_불러온다() {
        val server = FakeServer()
        val harness = Harness(server)
        val flow = ConnectFlow(harness.api, harness.sessions, harness.store, server.baseUrl)
        val proactive = ProactiveServer(harness.api, harness.sessions, MutableSharedFlow<ServerEvent.Proactive>(), flow)
        val ui = ContactsUi(FakeContacts(), "https://pickle.example.test", phonebook = PhonebookUi(book, FakePhone(PhonebookAccess.Granted)))
        flow.open(ConnectRequest("phonebook", actionId = "a1"))
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalContacts provides ui, LocalProactive provides ProactiveUi(server = proactive)) { ConnectOverlay(null) }
            }
        }
        scrollTap("동의하고 연결")
        rule.waitForIdle()
        assertEquals(listOf("start 1", "chunk", "end"), book.calls)
        server.shutdown()
    }

    @Test
    fun 번호_연락처_상세에서_전화를_부탁한다() {
        val sent = mutableListOf<String>()
        val ui = ContactsUi(FakeContacts(), "https://pickle.example.test", phonebook = PhonebookUi(book, FakePhone(PhonebookAccess.None)))
        rule.setContent {
            PickleTheme { CompositionLocalProvider(LocalContacts provides ui) { ChatHomeScreen("삐뺘", ChatState(), { sent += it }, { _, _ -> }, {}) } }
        }
        rule.tab("연락처")
        tap("엄마")
        tap("전화 부탁")
        rule.waitForIdle()
        assertEquals(listOf("엄마님한테 전화해 줘"), sent)
    }

    @Test
    fun 거절하면_설정_안내만_하고_올리지_않는다() {
        openAdd(PhonebookAccess.None)
        scrollTap("주소록 연결하기")
        scrollTap("동의하고 연결")
        rule.onNodeWithText("설정에서 허용해 주세요").assertExists()
        assertEquals(emptyList<String>(), book.calls)
    }
}
