package app.pickleclone

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ApiErrorBody
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.PcApp
import app.pickleclone.protocol.PcAppList
import app.pickleclone.protocol.PcCommand
import app.pickleclone.protocol.PcLinks
import app.pickleclone.protocol.PcPairConfirm
import app.pickleclone.protocol.PcPairFound
import app.pickleclone.protocol.PcRecord
import app.pickleclone.protocol.PcRevokeReply
import app.pickleclone.protocol.PcStore
import app.pickleclone.protocol.PcView
import app.pickleclone.protocol.PcsService
import app.pickleclone.protocol.PhoneKey
import app.pickleclone.protocol.SignedPcCap
import app.pickleclone.protocol.appRevokeMessage
import app.pickleclone.protocol.base64Url
import app.pickleclone.protocol.pairCodeHash
import app.pickleclone.protocol.pairMac
import app.pickleclone.protocol.pairPcMacMessage
import app.pickleclone.ui.ChatHomeScreen
import app.pickleclone.ui.LocalPairScanner
import app.pickleclone.ui.LocalPcs
import app.pickleclone.ui.PcCapHost
import app.pickleclone.ui.PcUi
import app.pickleclone.ui.peer.QrScanBlocked
import app.pickleclone.ui.peer.QrScanner
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.qr_play_services_old
import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import java.io.File
import java.util.Base64

private const val CODE = "FAKEPAXRCXDE2345"

/**
 * 나의 피클 > 내 PC. 그림 파일은 폴더를 줄 때만 남긴다:
 * ./gradlew :app:testProdDebugUnitTest --tests '*PcScreenTest' -Ppickle.screenshotDir=<폴더> (android/ 기준)
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "+w360dp-h800dp-xhdpi")
class PcScreenTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private class Server(var on: Boolean = true) : PcsService {
        val pcs = mutableListOf<PcView>()
        val caps = mutableListOf<SignedPcCap>()
        val deleted = mutableListOf<String>()

        override suspend fun list(): ApiResult<List<PcView>> =
            if (on) ApiResult.Ok(pcs.toList()) else ApiResult.Failure(404, ApiErrorBody("not_found"))

        override suspend fun lookup(codeHash: String): ApiResult<PcPairFound> =
            if (codeHash != pairCodeHash(CODE)) ApiResult.Failure(404, ApiErrorBody("pair_not_found", "코드가 맞지 않거나 시간이 지났어요"))
            else ApiResult.Ok(PcPairFound("pc-1", "PCKEY", pairMac(CODE, pairPcMacMessage("PCKEY")), "user-1"))

        override suspend fun confirm(request: PcPairConfirm): ApiResult<Unit> {
            pcs += PcView(request.pcId, request.name, "PCKEY", online = true)
            return ApiResult.Ok(Unit)
        }

        override suspend fun rename(id: String, name: String): ApiResult<Unit> = ApiResult.Ok(Unit)
        override suspend fun setCap(id: String, cap: SignedPcCap): ApiResult<Unit> = ApiResult.Ok(Unit).also { caps += cap }
        override suspend fun delete(id: String): ApiResult<Unit> = ApiResult.Ok(Unit).also {
            deleted += id
            pcs.removeAll { it.id == id }
        }

        override suspend fun approve(requestId: String, nonce: String, signature: String): ApiResult<Unit> = ApiResult.Ok(Unit)
        /** null 이면 화면 조작을 모르는 서버(404)다. */
        var apps: PcAppList? = null
        var revoke: (appId: String, nonce: String) -> PcRevokeReply = { _, _ -> PcRevokeReply("pending") }

        override suspend fun apps(id: String): ApiResult<PcAppList> = apps?.let { ApiResult.Ok(it) } ?: ApiResult.Failure(404, ApiErrorBody("not_found"))
        override suspend fun revokeApp(id: String, appId: String, nonce: String): ApiResult<PcRevokeReply> = ApiResult.Ok(revoke(appId, nonce))

        override suspend fun commands(id: String): ApiResult<List<PcCommand>> = ApiResult.Ok(
            listOf(
                PcCommand("t", 3, "pc_run", "npm run build -- --mode production\nrm -rf dist", "failed", 1, "2026-12-20T03:00:00Z"),
                PcCommand("t", 2, "pc_write", "C:\\Users\\fake\\피클\\메모.txt", "ran", null, "2026-12-20T02:00:00Z"),
                PcCommand(null, 1, "pc_delete", "C:\\Users\\fake\\피클\\old.log", "rejected", null, "2026-12-20T01:00:00Z"),
                PcCommand(null, 0, "pc_run", "sleep 60", "failed", null, "2026-12-20T00:00:00Z", end = "stopped"),
            ),
        )

        override suspend fun taskOf(cardId: String): ApiResult<String> = ApiResult.Ok("task-1")
        override suspend fun stop(taskId: String): ApiResult<Unit> = ApiResult.Ok(Unit)
    }

    private class Memory : PcStore {
        val map = mutableMapOf<String, PcRecord>()
        override fun get(id: String) = map[id]
        override fun put(record: PcRecord) { map[record.id] = record }
        override fun remove(id: String) { map.remove(id) }
        override fun isEmpty() = map.isEmpty()
    }

    private val server = Server()
    private val store = Memory()
    private val key = object : PhoneKey {
        override val publicKey = "PHONE"
        override fun sign(text: String) = "sig"
    }
    private var level = "ask_always"
    private val ui = PcUi(PcLinks(server, key, store, { "시험 사용자" }), level = { level })

    private var scanner: QrScanner? = null

    private fun show(capHost: Boolean = false) {
        rule.setContent {
            PickleTheme {
                CompositionLocalProvider(LocalPcs provides ui, LocalPairScanner provides scanner) {
                    ChatHomeScreen("콩이", ChatState(), {}, { _, _ -> }, {})
                    if (capHost) PcCapHost(ui)
                }
            }
        }
    }

    private fun await(text: String, substring: Boolean = false) = rule.waitUntil(5_000) { rule.onAllNodes(hasText(text, substring = substring)).fetchSemanticsNodes().isNotEmpty() }

    private fun tap(text: String) {
        await(text)
        rule.onNodeWithText(text).apply { runCatching { performScrollTo() } }.performClick()
    }

    private fun type(label: String, text: String) {
        rule.waitUntil(5_000) { rule.onAllNodes(hasContentDescription(label)).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithContentDescription(label).performTextReplacement(text)
    }

    private fun openPcs() {
        rule.onNodeWithText("나의 피클").performClick()
        tap("내 PC")
    }

    private fun save(name: String) {
        rule.waitForIdle()
        // 확인 창은 따로 뜨는 창이라 액티비티를 그리면 빠진다.
        val view = (ShadowDialog.getLatestDialog()?.takeIf { it.isShowing }?.window ?: rule.activity.window).decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        val dir = System.getProperty("pickle.screenshotDir").orEmpty()
        if (dir.isEmpty()) return
        File(dir).mkdirs()
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun known(id: String, name: String, online: Boolean) {
        server.pcs += PcView(id, name, "PCKEY", online = online, lastSeenAt = "2026-12-20T00:00:00Z")
        store.put(PcRecord(id, name, "PCKEY", "PHONE", "user-1", "ask_always", 1, System.currentTimeMillis()))
    }

    /** 빈 목록 → 추가 → 목록 → 상세 → 끊기. */
    private fun walk(suffix: String) {
        show()
        openPcs()
        await("등록한 PC 가 없어요")
        save("pc-01-empty$suffix")
        tap("PC 추가")
        type("PC 에 뜬 코드", "fake-paxr-cxde-2345")
        type("PC 이름", "거실")
        save("pc-02-add$suffix")
        rule.onAllNodes(hasText("PC 추가"))[1].performClick()
        await("켜짐")
        server.pcs += PcView("pc-9", "다른 폰에서 등록한 노트북", "OTHER", online = false, lastSeenAt = "2026-12-20T00:00:00Z", outdated = true)
        rule.onNodeWithContentDescription("뒤로").performClick()
        tap("내 PC")
        await("다른 폰에서 등록한 노트북")
        save("pc-03-list$suffix")
        tap("다른 폰에서 등록한 노트북")
        await("PC 프로그램을 새로 받아 주세요")
        save("pc-04-unknown$suffix")
        rule.onNodeWithContentDescription("뒤로").performClick()
        tap("거실")
        await("허락 수준")
        save("pc-05-detail$suffix")
        await("종료 코드 1", substring = true)
        rule.onNodeWithText("하지 않았어요", substring = true).performScrollTo()
        save("pc-08-history$suffix")
        rule.onNodeWithText("멈췄어요", substring = true).assertExists()
        tap("연결 끊기")
        await("「거실」 연결을 끊을까요?")
        save("pc-06-disconnect$suffix")
    }

    @Test
    fun 코드를_넣으면_목록에_뜨고_끊을_수_있다() {
        walk("")
        rule.onAllNodes(hasText("연결 끊기"))[1].performClick()
        rule.waitUntil(5_000) { server.deleted == listOf("pc-1") }
        rule.onNodeWithText("다른 폰에서 등록한 노트북").assertIsDisplayed()
        assertEquals(emptySet<String>(), store.map.keys)
    }

    @Test
    @Config(qualifiers = "+w320dp-h640dp-night-xhdpi", fontScale = 2f)
    fun 어두운_큰_글씨_좁은_화면() = walk("-large-dark")

    @Test
    fun QR_을_찍으면_코드_칸이_채워지고_추가는_사람이_누른다() {
        scanner = QrScanner { "PICKLE:$CODE" }
        show()
        openPcs()
        tap("PC 추가")
        tap("QR 찍기")
        await(CODE)
        assertEquals(emptyList<PcView>(), server.pcs)
        type("PC 이름", "거실")
        rule.onAllNodes(hasText("PC 추가"))[1].performClick()
        await("켜짐")
    }

    @Test
    fun 피클_PC_가_아닌_QR_은_그렇다고_말하고_다시_찍을_수_있다() {
        scanner = QrScanner { "ABCDEFGH23456789" }
        show()
        openPcs()
        tap("PC 추가")
        tap("QR 찍기")
        await("피클 PC 의 QR 이 아니에요. 다시 찍거나 코드를 넣어 주세요")
        rule.onNodeWithText("코드는 16자예요").assertDoesNotExist()
        rule.onNodeWithText("QR 찍기").assertIsEnabled()
    }

    @Test
    fun 스캐너를_못_쓰면_까닭과_함께_코드를_넣게_한다() {
        scanner = QrScanner { throw QrScanBlocked(Res.string.qr_play_services_old) }
        show()
        openPcs()
        tap("PC 추가")
        tap("QR 찍기")
        await("Google Play 서비스를 업데이트해야 해요. 코드를 넣어 주세요")
    }

    @Test
    fun 코드가_틀리면_서버의_말을_보인다() {
        show()
        openPcs()
        tap("PC 추가")
        type("PC 에 뜬 코드", "FAKEPAXRCXDE2346")
        type("PC 이름", "거실")
        rule.onAllNodes(hasText("PC 추가"))[1].performClick()
        await("코드가 맞지 않거나 시간이 지났어요")
    }

    @Test
    fun 기능이_꺼진_사용자에게는_줄이_없다() {
        server.on = false
        show()
        rule.onNodeWithText("나의 피클").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("내 PC").assertDoesNotExist()
    }

    @Test
    fun 열_때_수준이_높으면_물어보고_누르면_서명한다() {
        known("pc-1", "거실", true)
        level = "ask_irreversible"
        show(capHost = true)
        await("「거실」에도 적용할까요?")
        save("pc-07-raise")
        assertEquals(0, server.caps.size)
        tap("PC 에도 적용")
        rule.waitUntil(5_000) { server.caps.singleOrNull()?.cap?.level == "ask_irreversible" }
    }

    private fun openLevel(overall: String, record: String) {
        level = overall
        known("pc-1", "거실", online = true)
        store.put(store.map.getValue("pc-1").copy(level = record))
        show()
        openPcs()
        tap("거실")
        tap("허락 수준")
        await("이 PC 의 허락 수준")
        await("필요할 때만 허락 받기")
    }

    @Test
    fun 허락_수준은_이_PC_의_것을_고르고_올릴_때_한_번_묻는다() {
        openLevel(overall = "ask_irreversible", record = "ask_always")
        rule.onNodeWithText("매번 허락 받기").assertIsSelected()
        rule.onNodeWithText("필요할 때만 허락 받기").assertIsNotEnabled()
        rule.onNodeWithText("전체 허락 수준보다 높아요", substring = true).assertExists()
        save("pc-09-level")
        tap("되돌리기 힘든 일만 허락 받기")
        await("「거실」의 허락 수준을 올릴까요?")
        save("pc-10-level-raise")
        assertEquals(0, server.caps.size)
        tap("올리기")
        await("PC 설정")
        await("되돌리기 힘든 일만 허락 받기")
        assertEquals("ask_irreversible", server.caps.single().cap.level)
    }

    @Test
    fun 낮추면_바로_서명하고_앱을_열_때_다시_묻지_않는다() {
        openLevel(overall = "ask_when_needed", record = "ask_irreversible")
        tap("매번 허락 받기")
        await("PC 설정")
        assertEquals("ask_always", server.caps.single().cap.level)
        assertEquals("ask_when_needed", store.map.getValue("pc-1").declined)
        rule.onNodeWithContentDescription("뒤로").performClick()
        await("연결한 PC")
    }

    /** 가짜 PC 의 Ed25519 열쇠. SPKI DER 은 12바이트 머리와 32바이트 열쇠다. */
    private val pcSeed = Ed25519PrivateKeyParameters(ByteArray(32) { 7 }, 0)
    private val pcSpki = base64Url(Base64.getDecoder().decode("MCowBQYDK2VwAyEA") + pcSeed.generatePublicKey().encoded)

    private fun pcSigns(text: String): String = Ed25519Signer().run {
        init(true, pcSeed)
        val bytes = text.toByteArray()
        update(bytes, 0, bytes.size)
        base64Url(generateSignature())
    }

    private val memo = PcApp("app-memo", "예시 메모", "Example Software", "C:\\Program Files\\Example Software\\Example Memo\\memo.exe")
    private val note = PcApp("app-note", "예시 노트", "", "")

    private fun openApps(apps: PcAppList) {
        server.pcs += PcView("pc-1", "거실", pcSpki, online = apps.online, lastSeenAt = "2026-12-20T00:00:00Z")
        store.put(PcRecord("pc-1", "거실", pcSpki, "PHONE", "user-1", "ask_always", 1, System.currentTimeMillis()))
        server.apps = apps
        show()
        openPcs()
        tap("거실")
        await("다루는 프로그램")
    }

    private fun revokeFirst() = rule.onAllNodes(hasText("끄기"))[0].performScrollTo().performClick()

    private fun walkApps(suffix: String) {
        server.revoke = { appId, nonce -> PcRevokeReply("revoked", pcSigns(appRevokeMessage("pc-1", appId, nonce))) }
        openApps(PcAppList(true, listOf(memo, note)))
        rule.onNodeWithText("예시 메모").performScrollTo()
        rule.onNodeWithText("게시자 없음").assertExists()
        save("pc-09-apps$suffix")
        revokeFirst()
        await("껐어요")
        rule.onNodeWithText("껐어요").performScrollTo()
        save("pc-10-apps-revoked$suffix")
        assertEquals(1, rule.onAllNodes(hasText("끄기")).fetchSemanticsNodes().size)
    }

    @Test
    fun 다루는_프로그램을_보고_PC_가_서명해_답하면_껐다고_한다() = walkApps("")

    @Test
    @Config(qualifiers = "+w320dp-h640dp-night-xhdpi", fontScale = 2f)
    fun 다루는_프로그램은_어두운_큰_글씨_좁은_화면에서도_다_읽힌다() = walkApps("-large-dark")

    @Test
    fun PC_가_꺼져_맡아_두면_다음에_끈다고_한다() {
        openApps(PcAppList(true, listOf(memo)))
        revokeFirst()
        await("다음에 켜지면 꺼요")
        rule.onNodeWithText("껐어요").assertDoesNotExist()
    }

    @Test
    fun PC_의_서명이_맞지_않으면_껐다고_하지_않는다() {
        server.revoke = { appId, _ -> PcRevokeReply("revoked", pcSigns(appRevokeMessage("pc-1", appId, "옛 난수"))) }
        openApps(PcAppList(true, listOf(memo)))
        revokeFirst()
        await("PC 의 답을 확인하지 못했어요")
        rule.onNodeWithText("껐어요").assertDoesNotExist()
    }

    @Test
    fun 꺼진_PC_는_목록_대신_한_줄을_보인다() {
        openApps(PcAppList(false))
        rule.onNodeWithText("PC 를 켜면 볼 수 있어요").assertExists()
        save("pc-11-apps-offline")
    }

    @Test
    fun 화면_조작을_모르는_서버에서는_구역이_없다() {
        known("pc-1", "거실", true)
        show()
        openPcs()
        tap("거실")
        await("명령 기록")
        rule.onNodeWithText("다루는 프로그램").assertDoesNotExist()
    }
}

