package app.pickleclone.protocol

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** 휴대폰 주소록 권한. [Limited] 는 아이폰의 「일부만 허용」. */
enum class PhonebookAccess { Granted, Limited, None }

/** 이 폰의 주소록. 읽기만 한다. */
interface PhonebookSource {
    fun access(): PhonebookAccess
    suspend fun read(): List<DeviceContact>

    /** 번호를 읽을 나라. */
    fun region(): String?

    /** 「동의하고 연결」을 누른 계정. 끊으면 지운다. */
    var consented: String?

    /** 마지막으로 봤을 때 권한이 있었다. */
    var sawAccess: Boolean
}

private const val CHUNK = 1_000
private const val MAX_PEOPLE = 10_000
private const val MAX_NAME = 120
private const val MAX_NUMBERS = 20

/** 주소록을 서버에 올리고 권한이 바뀐 것을 따라간다(명세 15 §6.1·§9). */
class PhonebookSync(private val service: PhonebookService, private val device: PhonebookSource) {
    private val mutex = Mutex()

    /**
     * 화면을 열 때마다 부른다. 권한이 꺼짐에서 켜짐으로 바뀌었으면 한 번 불러오고,
     * 올려 둔 채 권한이 없어졌으면 끊는다. 주기 동기화는 없다.
     */
    suspend fun refresh(): ApiResult<Phonebook> = mutex.withLock {
        val listed = service.list()
        val book = (listed as? ApiResult.Ok)?.value ?: return@withLock listed
        withContext(NonCancellable) {
            val access = device.access()
            if (access == PhonebookAccess.None) {
                if (drop(book)) service.list() else listed
            } else {
                val turnedOn = !device.sawAccess
                device.sawAccess = true
                if (turnedOn && device.consented == book.account) {
                    send(access)
                    service.list()
                } else {
                    listed
                }
            }
        }
    }

    /**
     * 앱을 열 때 부른다(명세 21 §16.16). 연결해 둔 휴대폰이면 권한이 새로 켜졌을 때 올리고 없어졌으면 끊는다.
     * 주소록이 달라졌다고 저절로 올리지 않는다.
     */
    suspend fun reopen() {
        if (device.consented == null) return
        if ((service.list() as? ApiResult.Ok)?.value?.account == device.consented) refresh()
    }

    /** 권한이 없어진 휴대폰을 끊는다. 끊은 것이 있으면 true. */
    private suspend fun drop(book: Phonebook): Boolean {
        device.sawAccess = false
        val mine = book.thisDevice ?: return false
        return service.disconnect(mine.deviceId) is ApiResult.Ok
    }

    /** 「동의하고 연결」. 권한을 묻기 전에 부른다. */
    fun consent(account: String) {
        device.consented = account
    }

    /** 「다시 불러오기」. 답은 10,000명까지만 불러왔는가. */
    suspend fun upload(): ApiResult<Boolean> = mutex.withLock {
        val access = device.access()
        if (access == PhonebookAccess.None) return@withLock ApiResult.Failure(403, null)
        device.sawAccess = true
        withContext(NonCancellable) { send(access) }
    }

    /** 그 기기에서 불러온 것을 지운다. */
    suspend fun disconnect(source: SyncedDevice): ApiResult<Unit> = mutex.withLock {
        val done = service.disconnect(source.deviceId)
        if (done is ApiResult.Ok && source.current) device.consented = null
        done
    }

    private suspend fun read(): List<DeviceContact>? = try {
        device.read()
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        null
    }

    private suspend fun send(access: PhonebookAccess): ApiResult<Boolean> {
        // 읽지 못했으면 아무것도 지우지 않는다.
        val contacts = read() ?: return ApiResult.NetworkError(IllegalStateException("주소록을 읽지 못했다"))
        val started = service.startSync(contacts.size, access == PhonebookAccess.Limited)
        val syncId = (started as? ApiResult.Ok)?.value ?: return started.failed()
        val region = device.region()
        var capped = contacts.size > MAX_PEOPLE
        for ((index, part) in contacts.chunked(CHUNK).withIndex()) {
            val sent = service.sendChunk(syncId, index, region, part.map { it.copy(name = it.name.take(MAX_NAME), numbers = it.numbers.take(MAX_NUMBERS)) })
            val full = (sent as? ApiResult.Ok)?.value ?: return sent.failed()
            if (full) {
                capped = true
                break
            }
        }
        val ended = service.endSync(syncId)
        if (ended !is ApiResult.Ok) return ended.failed()
        return ApiResult.Ok(capped)
    }

    private fun <T> ApiResult<*>.failed(): ApiResult<T> = when (this) {
        is ApiResult.Failure -> ApiResult.Failure(status, error)
        is ApiResult.NetworkError -> ApiResult.NetworkError(cause)
        is ApiResult.Ok -> error("성공한 답이다")
    }
}
