package app.pickleclone.protocol

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

private class FakeServer : DictationServer {
    var session: ApiResult<DictationSession>? = ApiResult.Ok(DictationSession("server"))
    var text: ApiResult<String> = ApiResult.Ok("내일 세 시에 치과")
    val sent = mutableListOf<Pair<String, Int>>()
    var liveText: String? = "올리며 받은 글"
    val chunks = mutableListOf<Int>()
    var partial: ((String) -> Unit)? = null
    var closed = false

    override fun live(lang: String, onPartial: (String) -> Unit): DictationLive = object : DictationLive {
        init {
            partial = onPartial
        }

        override fun send(pcm: ByteArray) {
            chunks += pcm.size
        }

        override suspend fun finish() = liveText

        override fun close() {
            closed = true
        }
    }

    override suspend fun session(lang: String): ApiResult<DictationSession> = session ?: awaitCancellation()

    override suspend fun transcribe(lang: String, pcm: ByteArray): ApiResult<String> {
        sent += lang to pcm.size
        return text
    }
}

private class FakeRecorder : PcmRecorder {
    var opens = true
    var recording = false
    var pcm = ByteArray(32_000)

    var chunk: ((ByteArray) -> Unit)? = null

    override fun start(onLevel: (Float) -> Unit, onChunk: (ByteArray) -> Unit): Boolean {
        chunk = onChunk
        recording = opens
        return opens
    }

    override fun stop(): ByteArray {
        recording = false
        return pcm
    }

    override fun cancel() {
        recording = false
    }
}

private class FakeSpeech : DeviceSpeech {
    override var available = true
    var listener: SpeechListener? = null
    var starts = 0

    override fun start(lang: String, listener: SpeechListener) {
        starts++
        this.listener = listener
    }

    override fun stop() {}

    override fun cancel() {
        listener = null
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class DictationTest {
    private val server = FakeServer()
    private val recorder = FakeRecorder()
    private val speech = FakeSpeech()

    private fun TestScope.started(): Dictation = Dictation(server, recorder, speech, backgroundScope).also {
        it.start("ko")
        runCurrent()
    }

    @Test
    fun serverModeRecordsAndGivesTextOnlyAfterStop() = runTest {
        val dictation = started()
        assertEquals(DictationPhase.Listening, dictation.state.value.phase)
        assertTrue(recorder.recording)
        assertEquals(0, speech.starts)

        dictation.stop()
        runCurrent()
        assertEquals(listOf("ko" to 32_000), server.sent)
        assertEquals(DictationState(result = "내일 세 시에 치과"), dictation.state.value)
    }

    @Test
    fun streamingShowsTextWhileSpeakingAndFallsBackToThePostWhenItBreaks() = runTest {
        server.session = ApiResult.Ok(DictationSession("server", maxSeconds = 300, stream = true))
        val dictation = started()
        recorder.chunk!!(ByteArray(3_200))
        server.partial!!("내일 세")
        runCurrent()
        assertEquals(listOf(3_200), server.chunks)
        assertEquals("내일 세", dictation.state.value.partial)
        advanceTimeBy(61_000)
        assertEquals(DictationPhase.Listening, dictation.state.value.phase)

        dictation.stop()
        runCurrent()
        assertEquals(DictationState(result = "올리며 받은 글"), dictation.state.value)
        assertTrue(server.closed)
        assertEquals(emptyList(), server.sent)

        server.liveText = null
        dictation.start("ko")
        runCurrent()
        dictation.stop()
        runCurrent()
        assertEquals(listOf("ko" to 32_000), server.sent)
        assertEquals("내일 세 시에 치과", dictation.state.value.result)
    }

    @Test
    fun deviceModeWhenTheServerSaysSoFailsOrDoesNotAnswer() = runTest {
        for (answer in listOf(ApiResult.Ok(DictationSession("device")), ApiResult.NetworkError(RuntimeException()), ApiResult.Failure(500, null), null)) {
            server.session = answer
            val before = speech.starts
            val dictation = started()
            advanceTimeBy(6_001)
            runCurrent()
            assertEquals(before + 1, speech.starts, "$answer")
            assertEquals(DictationPhase.Listening, dictation.state.value.phase)
            dictation.cancel()
        }
    }

    @Test
    fun microphoneHidesOnAnOldServer() = runTest {
        server.session = ApiResult.Failure(404, null)
        assertEquals(DictationState(unsupported = true), started().state.value)
        assertEquals(0, speech.starts)
    }

    @Test
    fun failedTranscriptionAsksToSayItAgainOnTheDevice() = runTest {
        server.text = ApiResult.Failure(503, null)
        val dictation = started()
        dictation.stop()
        runCurrent()
        assertEquals(1, speech.starts)
        assertEquals(DictationNotice.SayAgain, dictation.state.value.notice)
        assertEquals(DictationPhase.Listening, dictation.state.value.phase)
    }

    @Test
    fun deviceModeKeepsListeningUntilStop() = runTest {
        server.session = ApiResult.Ok(DictationSession("device"))
        val dictation = started()
        speech.listener!!.onResult("내일")
        speech.listener!!.onError(SpeechError.NoSpeech)
        speech.listener!!.onPartial("세 시")
        assertEquals("내일 세 시", dictation.state.value.partial)
        assertEquals(3, speech.starts)

        dictation.stop()
        speech.listener!!.onResult("세 시에")
        assertEquals(DictationState(result = "내일 세 시에"), dictation.state.value)
    }

    @Test
    fun stopWithoutAnswerFromTheRecognizerKeepsWhatWasHeard() = runTest {
        server.session = ApiResult.Ok(DictationSession("device"))
        val dictation = started()
        speech.listener!!.onPartial("내일")
        dictation.stop()
        advanceTimeBy(3_001)
        runCurrent()
        assertEquals(DictationState(result = "내일"), dictation.state.value)
    }

    @Test
    fun stopsAtTheMaximumLength() = runTest {
        server.session = ApiResult.Ok(DictationSession("server", maxSeconds = 10))
        val dictation = started()
        advanceTimeBy(10_001)
        runCurrent()
        assertEquals("내일 세 시에 치과", dictation.state.value.result)
    }

    @Test
    fun cancelThrowsAway() = runTest {
        val dictation = started()
        dictation.cancel()
        advanceTimeBy(61_000)
        runCurrent()
        assertEquals(DictationState(), dictation.state.value)
        assertEquals(emptyList(), server.sent)
        assertEquals(false, recorder.recording)
    }

    @Test
    fun silenceAndMissingRecognizerSaySo() = runTest {
        recorder.pcm = ByteArray(0)
        val silent = started()
        silent.stop()
        assertEquals(DictationState(notice = DictationNotice.NoSpeech), silent.state.value)

        server.session = ApiResult.Ok(DictationSession("device"))
        speech.available = false
        assertEquals(DictationState(notice = DictationNotice.Unavailable), started().state.value)
    }

    @Test
    fun insertsAtTheCursorAndKeepsSpansThroughEdits() {
        val marks = DraftMarks()
        marks.edited("내일 해", cursor = 2)
        assertEquals("내일 치과 해", marks.insert("내일 해", "치과"))
        assertEquals(5, marks.cursor)
        assertEquals(listOf(DictatedSpan(3, 5)), marks.spans)

        marks.edited("꼭 내일 치과 해")
        assertEquals(listOf(DictatedSpan(5, 7)), marks.spans)
        marks.edited("꼭 내일 치X과 해")
        assertEquals(listOf(DictatedSpan(5, 6), DictatedSpan(7, 8)), marks.spans)

        marks.edited("")
        assertEquals(emptyList(), marks.spans)
    }

    @Test
    fun spansFollowTheTrimmedText() {
        val marks = DraftMarks()
        marks.edited("  ")
        assertEquals("  치과 ", marks.insert("  ", "치과") + " ")
        assertEquals(listOf(DictatedSpan(0, 2)), marks.spansForSending("  치과 "))
    }

    @Test
    fun resamplesToSixteenKilohertz() {
        val down = Resampler(48_000.0)
        assertContentEquals(byteArrayOf(0xff.toByte(), 0x3f), down.add(floatArrayOf(0.5f, 0.5f)) + down.add(floatArrayOf(0.5f)))
    }
}
