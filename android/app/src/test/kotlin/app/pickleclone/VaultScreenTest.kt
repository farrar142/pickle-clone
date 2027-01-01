package app.pickleclone

import app.pickleclone.protocol.ApiResult
import app.pickleclone.ui.ReportsUi
import app.pickleclone.ui.LocalReports
import app.pickleclone.vault.VaultResult
import app.pickleclone.vault.KeyState
import app.pickleclone.ui.LocalDeviceName
import android.view.ViewGroup
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextInputSelection
import androidx.compose.ui.test.pressKey
import androidx.compose.ui.text.TextRange
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.interpreter.parseBundle
import app.pickleclone.protocol.CardSnapshot
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ChatState
import app.pickleclone.ui.ACCESS_DAYS_TAG
import app.pickleclone.ui.CardsUi
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.DeviceUnlock
import app.pickleclone.ui.KeySetupScreen
import app.pickleclone.ui.LocalDeviceUnlock
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.vault_log_days
import org.robolectric.shadows.ShadowDialog
import org.jetbrains.compose.resources.getString
import app.pickleclone.ui.rowDetail
import app.pickleclone.vault.AccountKeys
import app.pickleclone.vault.BackedUpMasterKeyStore
import app.pickleclone.vault.CardInput
import app.pickleclone.vault.VaultError
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.util.concurrent.CountDownLatch

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class VaultScreenTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val server = FakeServer()
    private val node = FakeVault(server)
    private val vault = node.vault(Harness(server))
    private val bundle = parseBundle(File(System.getProperty("pickle.fixtures")!!, "bundles/vault-card.bundle.json").readText())!!

    @After
    fun down() = server.shutdown()

    private fun makeKey() = runBlocking { assertNull(vault.createKey()) }

    private fun awaitText(text: String) = rule.waitUntilExactlyOneExists(hasText(text), 5_000)

    /** 입력 칸의 이름은 접근성 이름이다. */
    private fun awaitField(label: String) = rule.waitUntilExactlyOneExists(hasContentDescription(label), 5_000)

    private fun secured() = rule.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0

    @Composable
    private fun Chat(form: String, extra: String = "", once: Boolean = false, onSend: (String) -> Unit = {}) {
        val state = """{"requestId":"req-1","form":"$form","site":"shop.example","label":"가짜 상점","once":$once,"status":"open","doneText":""$extra}"""
        PickleTheme {
            ChatHomeScreen(
                pickleName = "피클",
                state = ChatState(
                    items = listOf(ChatItem("m:c", "c", null, "pickle", "card", Json.parseToJsonElement("""{"cardId":"c1","bundleRef":"vault-card@1"}""").jsonObject, 3)),
                    loaded = true,
                    cards = mapOf("c1" to CardSnapshot(Json.parseToJsonElement(state), 5)),
                ),
                onSend = onSend,
                onChoose = { _, _ -> },
                onSignOut = {},
                cards = CardsUi(mapOf("vault-card@1" to bundle), "2026-12-22T04:00:00.000Z", vault = vault, holdMillis = 0),
            )
        }
    }

    private fun showCard(form: String) = rule.setContent { Chat(form) }

    private fun type(label: String, value: String) = rule.onNodeWithContentDescription(label).performTextInput(value)

    @Test
    fun 로그인_카드는_저장하면_금고에_저장됨이_되고_캡처를_막는다() {
        makeKey()
        showCard("login")
        rule.onNodeWithText("shop.example 로그인").assertExists()
        awaitText("로그인")
        rule.onNodeWithText("저장한 비밀번호가 맞지 않아요").assertDoesNotExist()
        assertEquals(true, secured())
        type("아이디, 이메일 또는 전화번호", "fake-user@example.test")
        type("비밀번호", "fake-password-000")
        rule.onNodeWithText("로그인").performScrollTo().performClick()
        awaitText("금고에 저장했어요")
        rule.onNodeWithContentDescription("비밀번호").assertDoesNotExist()
        assertEquals(1, server.count("/v1/vault/requests/req-1/complete"))
    }

    @Test
    fun 비밀번호를_모르면_forgot_으로_닫는다() {
        makeKey()
        showCard("login")
        // 양식이 뜨기 전에 누르면 카드가 길어지며 단추가 옮겨 간다. 뜬 뒤에 누른다.
        awaitText("로그인")
        rule.onNodeWithText("로그인 정보를 모르겠어요").performScrollTo().performClick()
        awaitText("비밀번호를 모르겠어요")
        rule.onNodeWithText("비밀번호를 모르겠어요").performScrollTo().performClick()
        rule.waitUntil(5_000) { server.count("/v1/vault/requests/req-1/dismiss") == 1 }
        assertEquals("forgot", node.sent("POST", "/v1/vault/requests/req-1/dismiss").single().getValue("reason").jsonPrimitive.content)
    }

    @Test
    fun 닫기_단추는_카드를_닫는다() {
        makeKey()
        showCard("login")
        // 양식이 뜨면 카드가 길어지고 목록이 끝으로 옮겨져 「닫기」가 화면 밖으로 나간다. 뜬 뒤에 끌어와 누른다.
        awaitText("로그인")
        rule.onNodeWithText("로그인하지 않을게요").performScrollTo().performClick()
        rule.waitUntil(5_000) { server.count("/v1/vault/requests/req-1/dismiss") == 1 }
        assertEquals("closed", node.sent("POST", "/v1/vault/requests/req-1/dismiss").single().getValue("reason").jsonPrimitive.content)
    }

    @Test
    fun 접근_카드는_접근을_켠다() {
        makeKey()
        node.commands.clear()
        showCard("access")
        rule.onNodeWithText("카드·연결 접근이 꺼져 있어요").assertExists()
        awaitText("카드·연결 접근 켜기")
        rule.onNodeWithText("카드·연결 접근 켜기").performScrollTo().performClick()
        awaitText("접근을 켰어요")
        assertEquals(listOf("set"), node.types)
    }

    @Test
    fun 접근_카드로_다시_켜도_끄기_전의_유지_기간이다() {
        makeKey()
        runBlocking {
            assertNull(vault.turnOn())
            assertNull(vault.setDays(8))
            assertNull(vault.turnOff())
        }
        showCard("access")
        rule.waitUntil(5_000) { rule.onAllNodes(hasText("8일 동안", substring = true)).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("카드·연결 접근 켜기").performScrollTo().performClick()
        awaitText("접근을 켰어요")
        assertEquals(8, lastSetDays())
    }

    private fun lastSetDays() = node.commands.last { it.getValue("type").jsonPrimitive.content == "set" }.getValue("days").jsonPrimitive.content.toInt()

    @Test
    fun 키가_없으면_카드에_키_만들기_단추() {
        showCard("login")
        awaitText("암호화 키 만들기")
        rule.onNodeWithText("넣는 값을 암호화하려면 이 휴대폰에 키가 있어야 해요").assertExists()
        rule.onNodeWithText("로그인").assertDoesNotExist()
        rule.onNodeWithText("암호화 키 만들기").performScrollTo().performClick()
        assertEquals(true, vault.setupOpen.value)
    }

    @Test
    fun 아직_모르는_양식은_업데이트_안내() {
        showCard("future")
        rule.onNodeWithText("앱을 업데이트해 주세요").assertExists()
    }

    @Test
    fun 넣던_값은_저장_상태에_남지_않는다() {
        makeKey()
        val restoration = StateRestorationTester(rule)
        restoration.setContent { Chat("login") }
        awaitText("로그인")
        type("비밀번호", "fake-password-000")
        restoration.emulateSavedInstanceStateRestore()
        awaitText("로그인")
        type("아이디, 이메일 또는 전화번호", "fake-user")
        // 비밀번호 칸이 비었으므로 저장 단추는 꺼져 있다.
        rule.onNodeWithText("로그인").performScrollTo().performClick()
        assertEquals(0, server.count("/v1/vault/requests/req-1/complete"))
    }

    @Test
    fun 키_설정_화면은_서버에_키가_없으면_만들고_닫힌다() {
        vault.openSetup()
        rule.setContent { PickleTheme { KeySetupScreen(vault) {} } }
        awaitText("암호화 키 만들기")
        rule.onNodeWithText("로그인 정보를\n암호화해서 저장해요").assertExists()
        rule.onNodeWithText("지금 방식에서는 서버 관리자가 저장한 값을 볼 수 있어요.").assertExists()
        assertEquals(true, secured())
        rule.onNodeWithText("암호화 키 만들기").performClick()
        rule.waitUntil(5_000) { !vault.setupOpen.value }
    }

    @Test
    fun 서버에_키가_있으면_만들기_단추가_없고_확인_뒤_다시_로그인한다() {
        makeKey()
        node.keyStore.keys.clear()
        var signedOut = 0
        rule.setContent { PickleTheme { KeySetupScreen(vault) { signedOut++ } } }
        awaitText("이 휴대폰의 암호화 키가\n달라요")
        rule.onNodeWithText("암호화 키 만들기").assertDoesNotExist()
        rule.onNodeWithText("새 키 만들기").performClick()
        rule.onNodeWithText("새 키를 만들까요?").assertExists()
        rule.onNodeWithText("저장한 로그인·카드·비밀 정보가 모두 지워지고 예전 기록을 읽을 수 없어요. 연결한 구글·네이버도 다시 연결해야 해요. 다시 로그인한 뒤 새 키를 만들어요.").assertExists()
        assertEquals(0, signedOut)
        rule.onAllNodes(hasText("새 키 만들기"))[1].performClick()
        rule.waitForIdle()
        assertEquals(1, signedOut)
        assertEquals(FakeVault.USER, node.pending.pending?.userId)
    }

    /** [blocks] 만 이어받은 새 휴대폰의 키 설정 화면. */
    private fun openOnNewPhone(blocks: FakeBlockStore): Pair<app.pickleclone.vault.Vault, FakeKeyStore> {
        val phone = FakeKeyStore()
        val vault = node.vault(Harness(server), keys = BackedUpMasterKeyStore(phone, blocks))
        vault.openSetup()
        rule.setContent { PickleTheme { KeySetupScreen(vault) {} } }
        return vault to phone
    }

    private fun oldPhoneMakesKey(blocks: FakeBlockStore) = runBlocking {
        assertNull(node.vault(Harness(server), keys = BackedUpMasterKeyStore(node.keyStore, blocks)).createKey())
    }

    @Test
    fun 새_휴대폰은_키를_찾는_동안_알리고_서버와_같으면_그대로_쓴다() {
        val blocks = FakeBlockStore()
        oldPhoneMakesKey(blocks)
        val gate = CountDownLatch(1)
        blocks.gate = gate
        val (vault, phone) = openOnNewPhone(blocks)
        awaitText("암호화 키를 찾고 있어요")
        gate.countDown()
        rule.waitUntil(5_000) { !vault.setupOpen.value }
        assertArrayEquals(node.keyStore.keys.getValue(FakeVault.USER), phone.keys.getValue(FakeVault.USER))
    }

    @Test
    fun 동기화를_켠_iPhone_은_이름을_넣어_알리고_늦게_온_키를_다시_찾아_쓴다() {
        val blocks = FakeBlockStore()
        oldPhoneMakesKey(blocks)
        val made = blocks.entries.values.single().copyOf()
        // 다른 기기의 새 키가 아직 오지 않았다. 이 기기에는 옛 키가 있다.
        val phone = FakeKeyStore().apply { save(FakeVault.USER, AccountKeys.newMasterKey()) }
        blocks.entries.replaceAll { _, _ -> phone.keys.getValue(FakeVault.USER).copyOf() }
        val vault = node.vault(Harness(server), keys = BackedUpMasterKeyStore(phone, blocks, shared = true))
        vault.openSetup()
        rule.setContent {
            PickleTheme { CompositionLocalProvider(LocalDeviceName provides "iPhone") { KeySetupScreen(vault) {} } }
        }
        awaitText("이 iPhone의 암호화 키가\n달라요")
        rule.onNodeWithText("같은 Apple 계정의 기기에서 키를 가져오는 데 몇 분 걸릴 수 있어요.").assertExists()

        blocks.entries.replaceAll { _, _ -> made }
        assertEquals(KeyState.Ready, runBlocking { (vault.status() as VaultResult.Ok).value.key })
        assertArrayEquals(made, phone.keys.getValue(FakeVault.USER))
    }

    @Test
    fun 찾은_키가_서버와_다르면_키가_달라요() {
        val blocks = FakeBlockStore()
        oldPhoneMakesKey(blocks)
        blocks.entries.replaceAll { _, _ -> AccountKeys.newMasterKey() }
        openOnNewPhone(blocks)
        awaitText("이 휴대폰의 암호화 키가\n달라요")
    }

    @Test
    fun 찾을_사본이_없으면_키가_달라요() {
        makeKey()
        openOnNewPhone(FakeBlockStore())
        awaitText("이 휴대폰의 암호화 키가\n달라요")
    }

    private fun awaitRow(row: String) = rule.waitUntilExactlyOneExists(hasText(row) and isEnabled(), 5_000)

    @Test
    fun 서버가_금고를_꺼_두면_금고_줄은_눌리지_않는다() {
        node.disabled = true
        rule.setContent { Chat("future") }
        rule.tab("나의 피클")
        rule.waitUntil(5_000) { server.requests.any { it.path == "/v1/vault" } }
        for (row in listOf("연결된 앱 및 서비스", "연결된 결제 수단", "추가 비밀 정보")) rule.onNodeWithText(row).assertIsNotEnabled()
    }

    private fun openApps() {
        rule.setContent { Chat("card") }
        rule.tab("나의 피클")
        awaitRow("연결된 앱 및 서비스")
        click("연결된 앱 및 서비스")
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE) // 덮인 요소를 빼는 셈은 진짜 Region 이 있어야 돈다.
    fun 연결된_앱이_없으면_빈_상태() {
        makeKey()
        openApps()
        awaitText("저장한 로그인이 없어요")
        rule.onNodeWithText("피클에 연결된 앱 및 서비스").assertExists()
        // 다른 요소가 덮으면 화면 읽기의 트리에서 빠진다(#308).
        assertEquals("저장한 로그인이 없어요", accessibilityNodeOf("저장한 로그인이 없어요")?.text?.toString())
        assertEquals(true, secured())
    }

    private fun accessibilityNodeOf(text: String): AccessibilityNodeInfo? {
        val node = rule.onNodeWithText(text).fetchSemanticsNode()
        return rule.runOnIdle { (node.root as ViewRootForTest).view.accessibilityNodeProvider.createAccessibilityNodeInfo(node.id) }
    }

    @Test
    fun 연결_끊기는_확인한_뒤에_지운다() {
        makeKey()
        runBlocking { vault.saveLogin("req-0", "shop.example", "fake-user", "fake-password-000") }
        val record = node.sent("POST", "/v1/vault/requests/req-0/complete").single().getValue("record")
        node.items = """[{"id":"item-1","keyId":"k","kind":"login","site":"shop.example","username":"fake-user","hasTotp":true,"record":$record}]"""
        openApps()
        awaitText("shop.example")
        rule.onNodeWithText("shop.example").performClick()
        awaitText("저장됨 · 바꾸려면 입력")
        rule.onNodeWithText("연결 끊기").performScrollTo().performClick()
        rule.onNodeWithText("shop.example 연결을 끊을까요?").assertExists()
        rule.onNode(hasText("fake-user 의 저장한", substring = true) and hasAnyAncestor(isDialog())).assertExists()
        assertEquals(0, server.requests.count { it.method == "DELETE" })
        rule.onAllNodes(hasText("연결 끊기"))[1].performClick()
        awaitText("저장한 로그인이 없어요")
        assertEquals(1, server.requests.count { it.method == "DELETE" })
    }

    private fun click(text: String) {
        val node = rule.onNodeWithText(text)
        // 아래 고정 버튼은 스크롤 밖에 있다.
        runCatching { node.performScrollTo() }
        node.performClick()
    }

    @Test
    fun 인증번호_카드는_맡기고_id_만_답한다() {
        makeKey()
        node.commands.clear()
        showCard("code")
        rule.onNodeWithText("shop.example 인증번호").assertExists()
        awaitText("확인")
        type("인증번호", "000000")
        click("확인")
        awaitText("보냈어요")
        assertEquals(listOf("renew", "deposit"), node.types)
        val body = node.sent("POST", "/v1/vault/requests/req-1/complete").single()
        assertEquals(setOf("oneTimeId"), body.keys)
        assertEquals(node.commands.last().getValue("one_time").jsonObject.getValue("id"), body.getValue("oneTimeId"))
    }

    @Test
    fun 접근이_꺼져_있으면_맡기지_않고_접근_켜기가_먼저_뜬다() {
        makeKey()
        node.off()
        node.commands.clear()
        rule.setContent { Chat("secret", once = true) }
        rule.onNodeWithText("가짜 상점").assertExists()
        awaitText("맡기기")
        rule.onNodeWithText("이번 작업에서 이 주소에 넣는 데만 쓰고, 넣으면 바로 지워요. 늦어도 하루 안에 지워져요.").assertExists()
        rule.onNodeWithText("글자가 보이는 칸에도 넣기").assertDoesNotExist()
        type("값", "fake-secret-000")
        click("맡기기")
        awaitText("카드·연결 접근 켜기")
        assertEquals(emptyList<String>(), node.types)
        click("카드·연결 접근 켜기")
        rule.waitUntil(5_000) { rule.onAllNodes(hasText("카드·연결 접근 켜기")).fetchSemanticsNodes().isEmpty() }
        click("맡기기")
        awaitText("비밀번호를 맡겼어요")
        assertEquals(listOf("set", "renew", "deposit"), node.types)
    }

    @Test
    fun 비밀_정보_카드는_일반_입력칸_허용과_함께_저장한다() {
        makeKey()
        showCard("secret")
        awaitText("저장")
        type("값", "fake-secret-000")
        click("글자가 보이는 칸에도 넣기")
        click("저장")
        awaitText("금고에 저장했어요")
        val body = node.sent("POST", "/v1/vault/requests/req-1/complete").single()
        assertEquals("true", body.getValue("allowPlain").jsonPrimitive.content)
        assertEquals("가짜 상점", body.getValue("label").jsonPrimitive.content)
    }

    @Test
    fun 결제_수단_카드는_번호를_암호문에만_넣는다() {
        makeKey()
        showCard("card")
        rule.onNodeWithText("결제 수단").assertExists()
        awaitText("카드 정보 입력")
        click("카드 정보 입력")
        type("카드 번호", "4111 1111 1111 1111")
        type("유효기간", "1230")
        type("CVC", "000")
        type("카드 명의자", "FAKE HOLDER")
        click("금고에 저장")
        awaitText("카드를 저장했어요")
        val body = node.sent("POST", "/v1/vault/requests/req-1/complete").single()
        assertEquals("""{"last4":"1111","exp":"12/30","holder":"FAKE HOLDER"}""", body.getValue("card").toString())
        assertEquals(false, body.toString().contains("411111111111"))
    }

    private val cardSite = ""","cardLast4":"1111","recordId":"rec-fake-0001","chain":["shop.example","pay.example"],"purchase":{"title":"가짜 주문","lines":["쿠키 1개","합계 1,000원"]}"""

    @Test
    fun 처음_넣는_곳은_보이는_호스트를_서명하고_주소가_단추_바로_위다() {
        makeKey()
        rule.setContent { Chat("card_site", cardSite) }
        awaitText("결제하고 이곳에 넣기")
        rule.onNodeWithText("처음 넣는 곳이에요").assertExists()
        val order = listOf("끝 1111", "피클이 적은 내용", "합계 1,000원", "pay.example", "shop.example",
            "주소가 맞는지 확인해 주세요.", "다음부터 같은 가게를 거쳐 위 주소에 올 때는 이 카드를 묻지 않고 넣어요.", "결제하고 이곳에 넣기", "넣지 않기")
        val tops = order.map { rule.onNodeWithText(it).fetchSemanticsNode().positionInRoot.y }
        assertEquals(tops.sorted(), tops)
        click("결제하고 이곳에 넣기")
        awaitText("결제하고 이곳에 넣기로 했어요")
        val bind = node.sent("POST", "/v1/vault/requests/req-1/complete").single().getValue("bind").jsonPrimitive.content
        val signed = "[\"pickle.vault.v1.card-site\",\"${FakeVault.USER}\",\"rec-fake-0001\",[\"shop.example\",\"pay.example\"]]"
        assertEquals(true, verifies(node.signPk!!, signed.toByteArray(), bind))
    }

    @Test
    fun 거쳐_온_화면이_없으면_바로_온_주소라고_말한다() {
        makeKey()
        rule.setContent { Chat("card_site", cardSite.replace(""""shop.example",""", "")) }
        awaitText("다음부터 다른 화면을 거치지 않고 위 주소에 올 때는 이 카드를 묻지 않고 넣어요.")
    }

    @Test
    fun 사이트를_정하지_않은_비밀은_처음_넣는_곳의_확인을_서명한다() {
        makeKey()
        rule.setContent { Chat("item_site", ",\"recordId\":\"rec-fake-0001\",\"chain\":[\"pay.example\"]") }
        awaitText("이곳에 넣기")
        for (shown in listOf("처음 넣는 곳이에요", "가짜 상점", "pay.example")) rule.onNodeWithText(shown).assertExists()
        click("이곳에 넣기")
        awaitText("이곳에 넣기로 했어요")
        val bind = node.sent("POST", "/v1/vault/requests/req-1/complete").single().getValue("bind").jsonPrimitive.content
        val signed = "[\"pickle.vault.v1.item-site\",\"${FakeVault.USER}\",\"rec-fake-0001\",[\"pay.example\"]]"
        assertEquals(true, verifies(node.signPk!!, signed.toByteArray(), bind))
    }

    @Test
    fun 시간이_지나_닫힌_카드는_까닭을_말한다() {
        makeKey()
        rule.setContent { Chat("code", ""","status":"expired"""") }
        awaitText("시간이 지나 닫혔어요")
    }

    @Test
    fun 넣은_곳과_거쳐_온_가게가_목록과_원본에서_같게_읽힌다() {
        makeKey()
        runBlocking { assertNull(vault.turnOn()) }
        node.event(
            System.currentTimeMillis(), "secret_release",
            """{"t":"secret_release","name":"SECRET_FAKE","record_id":"gone","origin":"https://pay.example","context":"「가짜 작업」 작업에서 shop.example에 저장한 값을 넣음"}""",
        )
        openLog()
        val memo = "「가짜 작업」 작업에서 shop.example를 거쳐 pay.example에 저장한 값을 넣음"
        val row = "가짜 작업 · pay.example"
        scrollTo(row)
        rule.onNodeWithText(row).performClick()
        awaitText("넣은 주소")
        rule.onNodeWithText("가짜 작업").assertExists()
        rule.onNodeWithText("거쳐 온 화면").assertExists()
        rule.onNodeWithText("shop.example").assertExists()
        rule.onNodeWithText("넣은 주소").assertExists()
        rule.onNodeWithText("지금은 삭제했어요").assertExists()
    }

    @Test
    fun 새_메모는_그대로_읽는다() {
        makeKey()
        runBlocking { assertNull(vault.turnOn()) }
        val memo = "「가짜 작업」 작업에서 shop.example를 거쳐 pay.example에 저장한 값을 넣음"
        node.event(System.currentTimeMillis(), "secret_release", """{"t":"secret_release","name":"SECRET_FAKE","record_id":"gone","origin":"https://pay.example","context":"$memo"}""")
        openLog()
        scrollTo("가짜 작업 · pay.example")
    }

    @Test
    fun 메모의_작업_이름은_이모지와_주소를_빼고_길면_줄인다() {
        assertEquals("우유 주문 · pay.example", rowDetail("「🛒 https://shop.example/a 에서 우유 주문」 작업에서 pay.example에 저장한 값을 넣음"))
        assertEquals("가짜 상점 주문 · pay.example", rowDetail("「shop.example에서 가짜 상점 주문」 작업에서 pay.example에 저장한 값을 넣음"))
        assertEquals("가나다라마바사아자차카타파하가나다라마바사아자차… · pay.example", rowDetail("「가나다라마바사아자차카타파하가나다라마바사아자차카타」 작업에서 pay.example에 저장한 값을 넣음"))
    }

    @Test
    fun 같은_번호와_유효기간의_카드는_번호_칸_아래에서_말하고_또_저장하지_않는다() {
        makeKey()
        runBlocking { assertNull(vault.saveCard(null, CardInput("4111111111111111", "12/99", "000", "FAKE HOLDER"))) }
        val record = node.sent("POST", "/v1/vault/items").single().getValue("record")
        node.items = """[{"id":"item-1","keyId":"k","kind":"card","card":{"last4":"1111","exp":"12/99","holder":"FAKE HOLDER"},"record":$record}]"""
        openPage("연결된 결제 수단", unlock = true)
        awaitText("카드 추가")
        click("카드 추가")
        awaitField("카드 번호")
        rule.onNodeWithText("카드 추가").assertExists()
        typeCard("12/99")
        click("저장")
        awaitText("이미 저장한 카드예요")
        assertEquals(1, saves())
    }

    @Test
    fun 먼저_닫힌_카드에_답하면_반영하지_않았다고_말한다() {
        makeKey()
        node.answered = "closed"
        showCard("login")
        awaitText("로그인")
        type("아이디, 이메일 또는 전화번호", "fake-user@example.test")
        type("비밀번호", "fake-password-000")
        click("로그인")
        awaitText("먼저 닫힌 카드라 누른 것은 반영하지 않았어요")
        rule.onNodeWithText("금고에 저장했어요").assertDoesNotExist()
        rule.onNodeWithContentDescription("비밀번호").assertDoesNotExist()
    }

    @Test
    fun 간편결제는_서버에_구현이_있을_때만_결제_수단에_보이고_연결한다() {
        makeKey()
        node.walletName = "가짜 간편결제"
        openPage("연결된 결제 수단", unlock = true)
        awaitText("가짜 간편결제")
        click("연결")
        awaitText("연결됨")
        rule.onNodeWithText("연결된 결제 수단이 없어요", substring = true).assertDoesNotExist()
        assertEquals("{}", server.requests.single { it.method == "POST" && it.path == "/v1/wallet/connect" }.body.clone().readUtf8())
    }

    @Test
    fun 간편결제_구현이_없으면_줄이_없다() {
        makeKey()
        openPage("연결된 결제 수단", unlock = true)
        awaitText("카드 추가")
        rule.waitUntil { server.requests.any { it.path == "/v1/wallet" } }
        rule.onNodeWithText("연결").assertDoesNotExist()
    }

    @Test
    fun 넣지_않기는_거절이다() {
        makeKey()
        rule.setContent { Chat("card_site", cardSite) }
        awaitText("넣지 않기")
        click("넣지 않기")
        awaitText("넣지 않았어요")
        for (kept in listOf("가짜 주문", "합계 1,000원", "끝 1111", "pay.example", "shop.example")) rule.onNodeWithText(kept).assertExists()
        rule.onNodeWithText("결제하고 이곳에 넣기").assertDoesNotExist()
        assertEquals("closed", node.sent("POST", "/v1/vault/requests/req-1/dismiss").single().getValue("reason").jsonPrimitive.content)
    }

    @Test
    fun 채팅에_적은_카드_번호는_보내지_않는다() {
        val sent = mutableListOf<String>()
        rule.setContent { Chat("future", onSend = { sent += it }) }
        rule.onNodeWithContentDescription("메시지를 입력하세요").performTextInput("번호는 4111-1111-1111-1111 이야")
        rule.onNodeWithContentDescription("보내기").performClick()
        rule.onNodeWithText("카드 번호는 채팅에 적지 말고 「나의 피클 › 연결된 결제 수단」에서 넣어 주세요.").assertExists()
        rule.onNodeWithText("번호는 4111-1111-1111-1111 이야").assertExists()
        assertEquals(emptyList<String>(), sent)
    }

    private fun openPage(row: String, unlock: Boolean, asked: MutableList<String> = mutableListOf()) {
        val fake = object : DeviceUnlock {
            @Composable
            override fun Prompt(title: String, onResult: (Boolean) -> Unit) {
                LaunchedEffect(Unit) {
                    asked += title
                    onResult(unlock)
                }
            }
        }
        rule.setContent { CompositionLocalProvider(LocalDeviceUnlock provides fake) { Chat("future") } }
        rule.tab("나의 피클")
        awaitRow(row)
        click(row)
    }

    @Test
    fun 기기_잠금을_풀지_못하면_들어가지_않는다() {
        makeKey()
        val asked = mutableListOf<String>()
        openPage("연결된 결제 수단", unlock = false, asked)
        rule.waitForIdle()
        assertEquals(listOf("연결된 결제 수단"), asked)
        rule.onNodeWithText("카드 추가").assertDoesNotExist()
        rule.onNodeWithText("추가 비밀 정보").assertExists()
    }

    @Test
    fun 결제_수단_화면에서_카드를_더한다() {
        makeKey()
        openPage("연결된 결제 수단", unlock = true)
        awaitText("카드 추가")
        rule.onNodeWithText("연결된 결제 수단이 없어요").assertExists()
        assertEquals(true, secured())
        click("카드 추가")
        awaitField("카드 번호")
        type("카드 번호", "4111111111111111")
        type("유효기간", "12/30")
        type("CVC", "000")
        type("카드 명의자", "FAKE HOLDER")
        click("저장")
        // "카드 추가" 는 입력 화면 제목에도 있어, 저장 요청이 갔는지를 직접 기다린다.
        rule.waitUntil(5_000) { saves() == 1 }
    }

    @Test
    fun 비밀_정보는_보기로_앱이_풀고_사이트를_바꾸면_다시_암호화한다() {
        makeKey()
        runBlocking { assertNull(vault.saveSecret(null, "가짜 출입번호", "fake-secret-000", listOf("shop.example"), false)) }
        val saved = node.sent("POST", "/v1/vault/items").single()
        node.items = """[{"id":"item-1","keyId":"k","kind":"secret","label":"가짜 출입번호","sites":["shop.example"],"record":${saved.getValue("record")}}]"""
        openPage("추가 비밀 정보", unlock = true)
        awaitText("가짜 출입번호")
        click("가짜 출입번호")
        awaitText("보기")
        rule.onNodeWithText("fake-secret-000").assertDoesNotExist()
        click("보기")
        awaitText("fake-secret-000")
        type("사이트", "https://www.other.example/path")
        click("사이트 추가")
        click("저장")
        rule.waitUntil(5_000) { server.requests.any { it.method == "PUT" } }
        val next = node.sent("PUT", "/v1/vault/items/item-1").single()
        assertEquals("""["shop.example","other.example"]""", next.getValue("sites").toString())
        assertEquals(false, next.getValue("record") == saved.getValue("record"))
    }

    private fun saves() = server.requests.count { it.method == "POST" && (it.path == "/v1/vault/items" || it.path?.endsWith("/complete") == true) }

    private fun typeCard(expiry: String) {
        type("카드 번호", "4111111111111111")
        type("유효기간", expiry)
        type("CVC", "000")
        type("카드 명의자", "FAKE HOLDER")
    }

    @Test
    fun 채팅의_카드_입력은_만료된_카드를_저장하지_않는다() {
        makeKey()
        showCard("card")
        awaitText("카드 정보 입력")
        click("카드 정보 입력")
        typeCard("01/20")
        click("금고에 저장")
        awaitText("만료된 카드예요")
        assertEquals(0, saves())
    }

    @Test
    fun 카드_번호_칸은_나눠_보이면서_중간에서_지우고_넣어도_숫자만_바뀐다() {
        makeKey()
        openPage("연결된 결제 수단", unlock = true)
        awaitText("카드 추가")
        click("카드 추가")
        awaitField("카드 번호")
        val number = rule.onNodeWithContentDescription("카드 번호")
        fun shown() = number.fetchSemanticsNode().config[SemanticsProperties.EditableText].text
        number.performTextInput("4111111111111111")
        assertEquals("4111 1111 1111 1111", shown())
        // 커서 자리는 나눔표를 뺀 값 기준이다. 다섯 번째 숫자 뒤에서 9 를 넣고 지운다.
        number.performTextInputSelection(TextRange(5))
        number.performTextInput("9")
        assertEquals("4111 1911 1111 1111 1", shown())
        // 둘째 묶음 맨 앞(나눔표 바로 뒤)에서 지우면 그 앞 숫자가 지워진다.
        number.performTextClearance()
        number.performTextInput("123456789")
        number.performTextInputSelection(TextRange(4))
        number.performKeyInput { pressKey(Key.Backspace) }
        assertEquals("1235 6789", shown())
        number.performTextClearance()
        number.performTextInput("123456789")
        assertEquals("1234 5678 9", shown())
    }

    @Test
    fun 카드_추가는_빈_칸과_틀린_칸과_만료를_칸마다_말한다() {
        makeKey()
        openPage("연결된 결제 수단", unlock = true)
        awaitText("카드 추가")
        click("카드 추가")
        awaitField("카드 번호")
        click("저장")
        for (message in listOf("카드 번호를 넣어 주세요", "유효기간을 넣어 주세요", "CVC를 넣어 주세요", "카드 명의자를 넣어 주세요")) awaitText(message)
        typeCard("01/20")
        awaitText("만료된 카드예요")
        click("저장")
        rule.waitForIdle()
        assertEquals(0, saves())
    }

    @Test
    fun 저장해_둔_카드가_만료되면_목록에_만료됨을_보인다() {
        makeKey()
        runBlocking { assertNull(vault.saveCard(null, CardInput("4111111111111111", "12/99", "000", "FAKE HOLDER"))) }
        val record = node.sent("POST", "/v1/vault/items").single().getValue("record")
        node.items = """[{"id":"item-1","keyId":"k","kind":"card","card":{"last4":"1111","exp":"01/20","holder":"FAKE HOLDER"},"record":$record}]"""
        openPage("연결된 결제 수단", unlock = true)
        awaitText("01/20 · 만료됨")
    }

    private fun openSecretForm() {
        openPage("추가 비밀 정보", unlock = true)
        awaitText("비밀 정보 추가")
        click("비밀 정보 추가")
        awaitField("어떤 값")
    }

    @Test
    fun 비밀_정보의_저장은_적어_둔_사이트를_함께_넣는다() {
        makeKey()
        openSecretForm()
        type("어떤 값", "가짜 출입번호")
        type("값", "fake-secret-000")
        type("사이트", "https://www.shop.example/path")
        click("저장")
        rule.waitUntil(5_000) { saves() == 1 }
        assertEquals("""["shop.example"]""", node.sent("POST", "/v1/vault/items").single().getValue("sites").toString())
    }

    @Test
    fun 비밀_정보의_빠지거나_틀린_칸은_칸_아래에_말한다() {
        makeKey()
        openSecretForm()
        click("저장")
        for (message in listOf("어떤 값인지 적어 주세요", "값을 넣어 주세요", "쓰이는 곳을 넣어 주세요")) awaitText(message)
        type("사이트", "가짜")
        awaitText("사이트 주소를 확인해 주세요")
        assertEquals(0, saves())
    }

    @Test
    fun 결제_수단에서_키를_만들면_카드에_맞는_제목이다() {
        openPage("연결된 결제 수단", unlock = true)
        awaitText("카드 정보를\n암호화해서 저장해요")
    }

    @Test
    fun 확인된_기록만_있으면_모두_확인됐다고_말한다() {
        makeKey()
        runBlocking { assertNull(vault.turnOn()) }
        node.event(System.currentTimeMillis(), "totp_code", """{"t":"totp_code","name":"LOGIN_FAKE","record_id":"gone","context":"가짜 메모"}""")
        openLog()
        awaitText("모두 확인됐어요")
        scrollTo("가짜 메모")
    }

    private fun 잃은_기록을_연다(reports: ReportsUi?) {
        makeKey()
        runBlocking { assertNull(vault.turnOn()) }
        node.event(System.currentTimeMillis(), "totp_code", """{"t":"totp_code","name":"LOGIN_FAKE","record_id":"gone","context":"가짜 메모"}""", lost = true)
        rule.setContent { CompositionLocalProvider(LocalReports provides reports) { Chat("card") } }
        rule.tab("나의 피클")
        awaitRow("연결된 앱 및 서비스")
        click("연결된 앱 및 서비스")
        awaitText("접근 기록")
        click("접근 기록")
        rule.waitUntil(5_000) { rule.onAllNodes(hasText("카드사 내역", substring = true)).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test
    fun 확인하지_못한_기록이_있고_신고를_받으면_문제_신고를_알린다() {
        잃은_기록을_연다(ReportsUi("1.0.0", "Pixel", null) { ApiResult.Ok(Unit) })
        rule.onNodeWithText("문제 신고", substring = true).assertExists()
    }

    @Test
    fun 신고를_받지_않으면_문제_신고를_말하지_않는다() {
        잃은_기록을_연다(null)
        rule.onNodeWithText("문제 신고", substring = true).assertDoesNotExist()
    }

    private fun openLog() {
        openApps()
        awaitText("접근 기록")
        click("접근 기록")
        awaitText("지금 암호화로 보호하고 있어요")
    }

    private fun openSettings() {
        rule.onNodeWithText("설정").performClick()
        awaitText("접근 유지 기간")
    }

    private fun scrollTo(text: String) = rule.onNode(hasScrollToNodeAction()).performScrollToNode(hasText(text))

    @Test
    fun 접근_기록은_횟수와_줄과_원본을_보인다() {
        makeKey()
        runBlocking {
            assertNull(vault.turnOn())
            assertNull(vault.saveSecret(null, "가짜 출입번호", "fake-secret-000", listOf("shop.example"), false))
        }
        val record = node.sent("POST", "/v1/vault/items").single().getValue("record")
        node.items = """[{"id":"item-1","keyId":"k","kind":"secret","label":"가짜 출입번호","sites":["shop.example"],"record":$record}]"""
        val id = record.jsonObject.getValue("id").jsonPrimitive.content
        val now = System.currentTimeMillis()
        node.event(
            now, "secret_release",
            """{"t":"secret_release","name":"SECRET_FAKE","record_id":"$id","origin":"https://shop.example","context":"가짜 메모"}""",
        )
        node.event(now - 86_400_000, "totp_code", """{"t":"totp_code","name":"LOGIN_FAKE","record_id":"gone"}""", lost = true)
        node.event(now - 1, "secret_release", """{"t":"secret_release","name":"STATE_FAKE","record_id":"gone","origin":"https://shop.example","context":"가짜 되살림"}""")
        openLog()

        rule.onNodeWithText("지금 방식에서는 서버 관리자가 저장한 값을 볼 수 있어요.").assertExists()
        // 값을 꺼낸 일은 읽기다. 내용을 못 받은 것도 이름으로 센다.
        rule.onNodeWithText("3").assertExists()
        rule.onAllNodesWithText("0").assertCountEquals(3)
        assertEquals(true, secured())
        rule.onNodeWithText("기록 1건이 빠졌어요", substring = true).assertExists()
        rule.onNodeWithText("처음 남긴 그대로예요").assertDoesNotExist()
        scrollTo("가짜 메모")
        rule.onNodeWithText("가짜 메모").performClick()
        awaitText("넣은 주소")
        // 상세의 제목은 누른 줄과 같다.
        rule.onNode(isDialog()).assertExists()
        rule.onNode(hasText("비밀 정보를 넣었어요") and hasAnyAncestor(isDialog())).assertExists()
        rule.onNodeWithText("원본").assertDoesNotExist()
        rule.onNode(hasText("shop.example") and hasAnyAncestor(isDialog())).assertExists()
        rule.onNodeWithText("https://shop.example").assertDoesNotExist()
        rule.onNodeWithText("가짜 출입번호").assertExists()
        rule.onNodeWithText("처음 남긴 그대로예요").assertExists()
        rule.onNodeWithText("메모").assertExists()
        rule.onNodeWithText("변조 확인").assertExists()
        rule.onNodeWithText("닫기").performClick()
        scrollTo("로그인 상태를 불러왔어요")
        scrollTo("이 기록을 확인하지 못했어요")
        scrollTo("어제")
    }

    @Test
    fun 접근_기록에서_기간을_바꾸고_끄고_다시_켠다() {
        makeKey()
        runBlocking { assertNull(vault.turnOn()) }
        openLog()
        openSettings()
        rule.onNodeWithTag(ACCESS_DAYS_TAG).performSemanticsAction(SemanticsActions.SetProgress) { it(7f) }
        awaitText(runBlocking { getString(Res.string.vault_log_days, rule.activity.getString(R.string.app_name), 7) })
        rule.waitUntil(5_000) { node.commands.last().getValue("type").jsonPrimitive.content == "set" && node.settings.size == 2 }

        rule.waitUntilExactlyOneExists(hasText("카드·연결 접근 끄기") and isEnabled(), 5_000)
        click("카드·연결 접근 끄기")
        rule.waitUntil(5_000) { rule.onAllNodesWithText("카드·연결 접근 끄기").fetchSemanticsNodes().isEmpty() }
        awaitText("카드·연결 접근이 꺼져 있어요")
        assertEquals("off", node.types.last())
        // 끈 뒤의 맡기기는 접근이 꺼졌다고 답해 접근 카드가 먼저 뜬다.
        runBlocking { assertEquals(VaultError.AccessOff, vault.handOver("req-1", "shop.example", "000000")) }

        click("카드·연결 접근 켜기")
        rule.waitUntil(5_000) { node.types.last() == "set" }
        awaitText("카드·연결 접근 끄기")
        assertEquals("set", node.types.last())
        assertEquals(7, lastSetDays())

        scrollTo("접근을 껐어요")
        scrollTo("유지 기간을 7일로 바꿨어요")
        scrollTo("접근을 켰어요 · 30일")
        rule.onAllNodesWithText("접근을 켰어요 · 30일")[0].assertHasNoClickAction()
    }

    @Test
    fun 유지_기간_슬라이더는_뒤로_가기_제스처에서_빼_달라고_알린다() {
        makeKey()
        runBlocking { assertNull(vault.turnOn()) }
        openLog()
        openSettings()
        rule.waitForIdle()
        // 시트는 제 창에 뜬다.
        val sheet = ShadowDialog.getLatestDialog().window!!.decorView
        val view = generateSequence(listOf(sheet)) { level -> level.flatMap { v -> if (v is ViewGroup) (0 until v.childCount).map(v::getChildAt) else emptyList() }.ifEmpty { null } }
            .flatten().first { it.systemGestureExclusionRects.isNotEmpty() }
        val excluded = view.systemGestureExclusionRects
        assertEquals("$excluded", true, excluded.any { it.left <= 0 && it.right >= view.width && it.height() > 0 })
    }

    @Test
    fun 같은_작업의_로그인_상태는_접히고_누르면_하나씩_보인다() {
        makeKey()
        runBlocking { assertNull(vault.turnOn()) }
        val now = System.currentTimeMillis()
        val memo = "「가짜 작업」 작업에서 shop.example 로그인 상태를 되살림"
        for (i in 0L..1L) {
            node.event(now - i, "secret_release", """{"t":"secret_release","name":"STATE_FAKE","record_id":"gone","context":"$memo"}""")
        }
        node.event(now - 2, "secret_store", """{"t":"secret_store","record_id":"gone"}""", lost = true)
        openLog()
        scrollTo("이 기록을 확인하지 못했어요")
        scrollTo("로그인 상태 2건")
        rule.onNodeWithText("로그인 상태를 불러왔어요").assertDoesNotExist()
        rule.onNodeWithText("가짜 작업", substring = true).assertDoesNotExist()
        click("로그인 상태 2건")
        rule.onAllNodesWithText("로그인 상태를 불러왔어요").assertCountEquals(2)
    }

    @Test
    fun 목록을_못_읽으면_기록을_불러오지_못했다고_말한다() {
        makeKey()
        node.listBroken = true
        openApps()
        awaitText("접근 기록")
        click("접근 기록")
        awaitText("기록을 불러오지 못했어요")
    }

    @Test
    fun 다시_로그인하고_돌아오면_새_키를_만들고_되었다고_말한다() {
        makeKey()
        node.keyStore.keys.clear()
        vault.rememberNewKey()
        runBlocking { vault.onForeground() }
        rule.setContent { PickleTheme { KeySetupScreen(vault) {} } }
        awaitText("새 키를 만들었어요")
        assertEquals(true, vault.setupOpen.value)
        rule.onNodeWithText("확인").performClick()
        assertEquals(false, vault.setupOpen.value)
    }

    /** 키가 다른 기기의 안내와 단추. 단추는 키 설정 화면을 연다. */
    private fun assertKeyNotice() {
        // 키 설정 화면이 떠 있으면 아래 화면의 안내와 같은 단추가 둘이 된다. 읽히는 순서에 걸리지 않게 먼저 닫는다.
        vault.closeSetup()
        rule.waitForIdle()
        awaitText("새 키 만들기")
        rule.onNodeWithText("이 휴대폰의 암호화 키가 달라요").assertExists()
        rule.onNodeWithText("새 키 만들기").performClick()
        assertEquals(true, vault.setupOpen.value)
    }

    @Test
    fun 키가_다르면_채팅_입력_카드에_안내와_새_키_만들기() {
        makeKey()
        node.keyStore.keys.clear()
        showCard("login")
        assertKeyNotice()
        rule.onNodeWithText("로그인").assertDoesNotExist()
    }

    @Test
    fun 키가_다르면_연결된_앱에서도_들어갈_때_알리고_접근_기록도_같다() {
        makeKey()
        runBlocking { vault.saveLogin("req-0", "shop.example", "fake-user", "fake-password-000") }
        val record = node.sent("POST", "/v1/vault/requests/req-0/complete").single().getValue("record")
        node.items = """[{"id":"item-1","keyId":"k","kind":"login","site":"shop.example","username":"fake-user","record":$record}]"""
        node.keyStore.keys.clear()
        openApps()
        rule.waitUntil(5_000) { vault.setupOpen.value }
        assertKeyNotice()
        vault.closeSetup()
        // 저장한 로그인을 눌러도 바꾸는 칸은 없다.
        click("shop.example")
        awaitText("새 키 만들기")
        rule.onNodeWithContentDescription("비밀번호").assertDoesNotExist()
        rule.onNodeWithContentDescription("뒤로").performClick()
        awaitText("접근 기록")
        click("접근 기록")
        assertKeyNotice()
    }

    @Test
    fun 키가_다르면_결제_수단에_같은_안내() {
        makeKey()
        node.keyStore.keys.clear()
        openPage("연결된 결제 수단", unlock = true)
        rule.waitUntil(5_000) { vault.setupOpen.value }
        assertKeyNotice()
    }

    @Test
    fun 키가_다르면_비밀_정보에_같은_안내() {
        makeKey()
        node.keyStore.keys.clear()
        openPage("추가 비밀 정보", unlock = true)
        rule.waitUntil(5_000) { vault.setupOpen.value }
        assertKeyNotice()
    }

    @Test
    fun 접근_기록에_접근_유지_기간이_이름과_값으로_보인다() {
        makeKey()
        runBlocking { assertNull(vault.turnOn()) }
        openLog()
        openSettings()
        // 값과 오른쪽 끝 눈금.
        rule.onAllNodesWithText("30일").assertCountEquals(2)
    }

    @Test
    fun 틀린_비밀번호로_다시_뜬_카드는_까닭과_쓰던_아이디를_보인다() {
        makeKey()
        rule.setContent { Chat("login", ""","reason":"wrong_password","username":"fake-user@example.test"""") }
        awaitText("저장한 비밀번호가 맞지 않아요")
        rule.onNodeWithText("fake-user@example.test").assertExists()
    }

    @Test
    fun 틀린_인증번호_카드는_까닭과_온_곳을_보인다() {
        makeKey()
        rule.setContent { Chat("code", ""","reason":"wrong_code","channel":"sms"""") }
        awaitText("인증번호가 맞지 않아요")
        rule.onNodeWithText("문자로 온 번호예요").assertExists()
    }

    @Test
    fun 접근_기록은_한_일로_적고_맡긴_인증번호를_비밀_정보로_세지_않고_지운_일은_숨긴다() {
        makeKey()
        runBlocking { assertNull(vault.turnOn()) }
        val now = System.currentTimeMillis()
        node.event(now, "secret_release", """{"t":"secret_release","name":"LOGIN_FAKE"}""")
        node.event(now - 1, "secret_release", """{"t":"secret_release","name":"ONCE_FAKE","context":"[인증번호] 가짜 메모"}""")
        node.event(now - 2, "one_time_discard", """{"t":"one_time_discard","context":"[인증번호] 쓴 값 지우기"}""")
        openLog()
        rule.onNodeWithText("2").assertExists()
        rule.onAllNodesWithText("0").assertCountEquals(3)
        scrollTo("비밀번호를 넣었어요")
        scrollTo("인증번호를 넣었어요")
        rule.onNodeWithText("가짜 메모").assertExists()
        rule.onNodeWithText("쓴 값 지우기").assertDoesNotExist()
        rule.onNodeWithText("one_time_discard").assertDoesNotExist()
    }

    @Test
    fun 결제_한_번은_한_줄이고_상세에_넣은_값이_있다() {
        makeKey()
        runBlocking { assertNull(vault.turnOn()) }
        val now = System.currentTimeMillis()
        val memo = "「가짜 주문」 작업에서 shop.example를 거쳐 pay.example에 저장한 값을 넣음"
        listOf("card_number", "card_cvc").forEachIndexed { i, field ->
            node.event(
                now + i, "secret_release",
                """{"t":"secret_release","kind":"vault_card","field":"$field","record_id":"gone","origin":"https://pay.example","context":"$memo"}""",
            )
        }
        openLog()
        // 카드 번호와 CVC 를 꺼낸 것은 읽기 둘이다.
        rule.onNodeWithText("2").assertExists()
        scrollTo("가짜 주문 · pay.example")
        rule.onAllNodesWithText("카드를 넣었어요").assertCountEquals(1)
        rule.onNodeWithText("CVC를 넣었어요").assertDoesNotExist()
        rule.onNodeWithText("카드를 넣었어요").performClick()
        awaitText("넣은 값")
        rule.onNodeWithText("카드 번호, CVC").assertExists()
        rule.onNodeWithText("shop.example").assertExists()
    }

    @Test
    fun 앱에_보낸_요청은_한_줄로_세고_상세에_보낸_요청이_있다() {
        makeKey()
        runBlocking { assertNull(vault.turnOn()) }
        val now = System.currentTimeMillis()
        listOf("messages", "labels").forEachIndexed { i, path ->
            node.event(
                now + i, "provider_request",
                """{"t":"provider_request","provider":"google_workspace","method":"GET","host":"gmail.googleapis.com","path":"/$path","context":"가짜 확인"}""",
            )
        }
        openLog()
        scrollTo("Gmail 읽기")
        rule.onNodeWithText("2번 · 가짜 확인").assertExists()
        rule.onNodeWithText("Gmail 읽기").performClick()
        awaitText("보낸 요청들")
        rule.onNodeWithText("GET gmail.googleapis.com/labels", substring = true).assertExists()
    }

    @Test
    fun 값을_꺼내_쓴_앱의_줄에는_호스트가_있고_상세에_원문이_없다고_보인다() {
        makeKey()
        runBlocking { assertNull(vault.turnOn()) }
        node.event(
            System.currentTimeMillis(), "secret_release",
            """{"t":"secret_release","name":"CONN_FAKE","record_id":"gone","origin":"https://api.todo.example","context":"FakeTodo list_tasks"}""",
        )
        openLog()
        scrollTo("연결한 서비스")
        rule.onNodeWithText("FakeTodo list_tasks · api.todo.example").assertExists()
        rule.onNodeWithText("연결한 서비스").performClick()
        awaitText("서버가 값을 꺼내 보낸 것이라 요청 원문은 없어요")
    }

    @Test
    fun 접근을_끄면_연결된_앱의_배너에_보인다() {
        makeKey()
        runBlocking {
            assertNull(vault.turnOn())
            assertNull(vault.turnOff())
        }
        openApps()
        awaitText("카드·연결 접근이 꺼져 있어요")
        rule.onNodeWithText("지금 암호화로 보호하고 있어요").assertExists()
    }

    @Test
    fun 백그라운드에서_깨어나면_켜_둔_접근만_다시_시작한다() {
        makeKey()
        runBlocking { assertNull(vault.turnOff()) }
        val off = node.types.size
        runBlocking { vault.onBackground() }
        assertEquals(off, node.types.size)
        runBlocking {
            assertNull(vault.turnOn())
            vault.onBackground()
        }
        assertEquals("renew", node.types.last())
        val sent = node.types.size
        // 한 시간 안에는 다시 보내지 않는다.
        runBlocking { vault.onBackground() }
        assertEquals(sent, node.types.size)
    }

    @Test
    fun 끝난_카드_넣는_곳_확인은_묻는_제목을_남기지_않는다() {
        makeKey()
        rule.setContent { Chat("card_site", ""","cardLast4":"1111","recordId":"rec-fake","chain":["pay.example"]""") }
        awaitText("처음 넣는 곳이에요")
        awaitText("넣지 않기")
        rule.onNodeWithText("넣지 않기").performScrollTo().performClick()
        awaitText("카드 넣는 곳 확인")
        rule.onNodeWithText("처음 넣는 곳이에요").assertDoesNotExist()
    }

    @Test
    fun 끊긴_채_뜬_접근_카드는_다시_시도_뒤에_유지_기간을_읽는다() {
        makeKey()
        runBlocking {
            assertNull(vault.turnOn())
            assertNull(vault.setDays(17))
            assertNull(vault.turnOff())
        }
        node.down = true
        showCard("access")
        awaitText("다시 시도")
        node.down = false
        rule.onNodeWithText("다시 시도").performScrollTo().performClick()
        rule.waitUntil(5_000) { rule.onAllNodes(hasText("17일 동안", substring = true)).fetchSemanticsNodes().isNotEmpty() }
    }
}
