package app.pickleclone.protocol

import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

private class FakeDevice(var granted: PhonebookAccess = PhonebookAccess.None, var people: List<DeviceContact> = emptyList()) : PhonebookSource {
    override var consented: String? = null
    override var sawAccess = false
    override var synced: String? = null
    override fun access() = granted
    override suspend fun read() = people
    override fun region() = "KR"
}

private class FakeBook(var connected: Boolean = false, val capAt: Int = Int.MAX_VALUE) : PhonebookService {
    val calls = mutableListOf<String>()
    private fun done(call: String): ApiResult<Unit> = ApiResult.Ok(Unit).also { calls += call }
    override suspend fun list() = ApiResult.Ok(Phonebook("u1", if (connected) listOf(SyncedDevice("d1", current = true)) else emptyList()))
    override suspend fun entries(ids: List<String>) = ApiResult.Ok(emptyList<PhonebookEntry>())
    override suspend fun startSync(total: Int, partial: Boolean) = ApiResult.Ok("s1").also { calls += "start $total $partial" }
    override suspend fun sendChunk(syncId: String, index: Int, region: String?, contacts: List<DeviceContact>) =
        ApiResult.Ok(index >= capAt).also { calls += "chunk $index ${contacts.size}" }
    override suspend fun endSync(syncId: String) = done("end").also { connected = true }
    override suspend fun disconnect(deviceId: String) = done("disconnect $deviceId").also { connected = false }
    override suspend fun create(name: String, number: String) = done("create")
    override suspend fun update(id: String, name: String, numbers: List<PhonebookNumber>?) = done("update")
    override suspend fun delete(id: String) = done("delete")
}

private fun people(n: Int) = List(n) { DeviceContact("$it", "사람$it", listOf(PhonebookNumber("010"))) }

class PhonebookSyncTest {
    @Test
    fun uploadsOnceWhenPermissionTurnsOnAfterConsent() = runTest {
        val device = FakeDevice(people = people(1_001))
        val book = FakeBook()
        val sync = PhonebookSync(book, device)
        sync.refresh()
        sync.consent("u1")
        device.granted = PhonebookAccess.Limited
        sync.refresh()
        sync.refresh()
        assertEquals(listOf("start 1001 true", "chunk 0 1000", "chunk 1 1", "end"), book.calls)
    }

    @Test
    fun doesNotUploadForAnotherAccountOrWithoutConsent() = runTest {
        val device = FakeDevice(PhonebookAccess.Granted, people(1))
        val book = FakeBook()
        device.consented = "someone-else"
        PhonebookSync(book, device).refresh()
        assertEquals(emptyList(), book.calls)
    }

    @Test
    fun disconnectsWhenPermissionIsTakenAway() = runTest {
        val book = FakeBook(connected = true)
        PhonebookSync(book, FakeDevice(PhonebookAccess.None)).refresh()
        assertEquals(listOf("disconnect d1"), book.calls)
    }

    @Test
    fun disconnectsOnOpenWhenPermissionIsTakenAway() = runTest {
        val book = FakeBook(connected = true)
        val device = FakeDevice(PhonebookAccess.None).apply { consented = "u1" }
        PhonebookSync(book, device).reopen()
        assertEquals(listOf("disconnect d1"), book.calls)
    }

    @Test
    fun keepsOnOpenWhenAnotherAccountConsented() = runTest {
        val book = FakeBook(connected = true)
        val device = FakeDevice(PhonebookAccess.None).apply { consented = "someone-else" }
        PhonebookSync(book, device).reopen()
        assertEquals(emptyList(), book.calls)
    }

    @Test
    fun stopsSendingWhenServerIsFull() = runTest {
        val book = FakeBook(capAt = 0)
        val result = PhonebookSync(book, FakeDevice(PhonebookAccess.Granted, people(2_000))).upload()
        assertEquals(true, (result as ApiResult.Ok).value)
        assertEquals(listOf("start 2000 false", "chunk 0 1000", "end"), book.calls)
    }

    @Test
    fun rereadsOnOpenOncePerDayOnlyWhenChanged() = runTest {
        var now = 1_000L
        val day = 24 * 60 * 60 * 1000L
        val device = FakeDevice(PhonebookAccess.Granted, people(1))
        val book = FakeBook()
        val sync = PhonebookSync(book, device) { now }
        sync.reopen()
        assertEquals(emptyList(), book.calls)
        sync.consent("u1")
        sync.upload()
        book.calls.clear()

        device.people = people(2)
        now += day - 1
        sync.reopen()
        assertEquals(emptyList(), book.calls)

        now += 1
        sync.reopen()
        assertEquals(listOf("start 2 false", "chunk 0 2", "end"), book.calls)

        book.calls.clear()
        now += day
        sync.reopen()
        assertEquals(emptyList(), book.calls)
    }
}
