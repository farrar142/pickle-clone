package app.pickleclone.vault

import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.ObjCSignatureOverride
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.convert
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.withContext
import platform.CoreBluetooth.*
import platform.Foundation.NSData
import platform.Foundation.NSError
import platform.Foundation.NSNumber
import platform.Foundation.create
import platform.darwin.NSObject
import platform.posix.memcpy

private val CHALLENGE get() = CBUUID.UUIDWithString(VaultTransfer.CHALLENGE_CHARACTERISTIC)
private val PROOF get() = CBUUID.UUIDWithString(VaultTransfer.PROOF_CHARACTERISTIC)

/**
 * Core Bluetooth. manager 는 옮기기를 시작할 때 만들고 끝나면 버린다. 그때 시스템이 권한을 묻는다
 * (`NSBluetoothAlwaysUsageDescription` 은 옮기기 화면과 함께 넣는다). callback 은 main queue 로 온다.
 */
class IosProximityLink : ProximityLink {
    override suspend fun advertise(serviceUuid: String, service: ProximityService) = withContext(Dispatchers.Main) {
        val delegate = Peripheral(service)
        val manager = CBPeripheralManager(delegate = delegate, queue = null)
        try {
            delegate.state.await()?.let { throw ProximityException(it) }
            val uuid = CBUUID.UUIDWithString(serviceUuid)
            val gattService = CBMutableService(type = uuid, primary = true)
            gattService.setCharacteristics(
                listOf(
                    CBMutableCharacteristic(type = CHALLENGE, properties = CBCharacteristicPropertyRead, value = null, permissions = CBAttributePermissionsReadable),
                    CBMutableCharacteristic(type = PROOF, properties = CBCharacteristicPropertyWrite, value = null, permissions = CBAttributePermissionsWriteable),
                ),
            )
            manager.addService(gattService)
            // 서비스를 더한 것이 확인된 뒤 광고한다.
            delegate.added.await()
            manager.startAdvertising(mapOf<Any?, Any>(CBAdvertisementDataServiceUUIDsKey to listOf(uuid)))
            service.awaitVerifiedOr(delegate.failed)
        } finally {
            if (manager.state == CBManagerStatePoweredOn) {
                manager.stopAdvertising()
                manager.removeAllServices()
            }
            manager.delegate = null
        }
    }

    override suspend fun scan(serviceUuid: String, exchange: suspend (ProximityPeer) -> Boolean) = withContext(Dispatchers.Main) {
        val delegate = Central()
        val manager = CBCentralManager(delegate = delegate, queue = null)
        val uuid = CBUUID.UUIDWithString(serviceUuid)
        try {
            delegate.state.await()?.let { throw ProximityException(it) }
            // 연결에 실패한 기기를 다시 시도하려면 같은 광고를 다시 받아야 한다. 앱이 앞에 있을 때만 쓴다.
            manager.scanForPeripheralsWithServices(listOf(uuid), mapOf<Any?, Any>(CBCentralManagerScanOptionAllowDuplicatesKey to NSNumber(bool = true)))
            untilFailure(delegate.failed) { exchangeWithFound(delegate.found, { delegate.connect(manager, it, uuid) }, exchange) }
        } finally {
            if (manager.state == CBManagerStatePoweredOn) manager.stopScan()
            manager.delegate = null
        }
    }
}

/** 블루투스를 쓸 수 있으면 `null`. 처음이면 시스템이 권한을 묻는다. 카메라를 열기 전에 본다. */
suspend fun iosBluetoothState(): ProximityException.Reason? = withContext(Dispatchers.Main) {
    val delegate = Central()
    val manager = CBCentralManager(delegate = delegate, queue = null)
    try {
        delegate.state.await()
    } finally {
        manager.delegate = null
    }
}

/** 아직 정해지지 않았으면 `false`, 쓸 수 있으면 `null` 로, 아니면 까닭으로 채운다. */
private fun CompletableDeferred<ProximityException.Reason?>.settle(state: CBManagerState) {
    when (state) {
        CBManagerStatePoweredOn -> complete(null)
        CBManagerStatePoweredOff -> complete(ProximityException.Reason.OFF)
        CBManagerStateUnauthorized -> complete(ProximityException.Reason.PERMISSION)
        CBManagerStateUnsupported -> complete(ProximityException.Reason.UNSUPPORTED)
        else -> Unit
    }
}

/** 처음 상태를 정한 뒤에 블루투스를 쓸 수 없게 되면 [failed] 를 `OFF` 로 채운다. */
private fun CompletableDeferred<ProximityException.Reason?>.update(state: CBManagerState, failed: CompletableDeferred<ProximityException>) {
    if (isCompleted && state != CBManagerStatePoweredOn) failed.complete(ProximityException(ProximityException.Reason.OFF))
    settle(state)
}

private fun failure() = ProximityException(ProximityException.Reason.FAILED)

private class Peripheral(private val service: ProximityService) : NSObject(), CBPeripheralManagerDelegateProtocol {
    val state = CompletableDeferred<ProximityException.Reason?>()
    val added = CompletableDeferred<Unit>()
    val failed = CompletableDeferred<ProximityException>()

    override fun peripheralManagerDidUpdateState(peripheral: CBPeripheralManager) = state.update(peripheral.state, failed)

    @ObjCSignatureOverride
    override fun peripheralManager(peripheral: CBPeripheralManager, didAddService: CBService, error: NSError?) {
        if (error == null) added.complete(Unit) else added.completeExceptionally(failure())
    }

    override fun peripheralManagerDidStartAdvertising(peripheral: CBPeripheralManager, error: NSError?) {
        if (error != null) failed.complete(failure())
    }

    override fun peripheralManager(peripheral: CBPeripheralManager, didReceiveReadRequest: CBATTRequest) {
        val request = didReceiveReadRequest
        if (request.characteristic.UUID != CHALLENGE) return peripheral.respondToRequest(request, CBATTErrorReadNotPermitted)
        val value = service.read(request.offset.toInt())
        if (value == null) return peripheral.respondToRequest(request, CBATTErrorInvalidOffset)
        request.value = value.toNSData()
        peripheral.respondToRequest(request, CBATTErrorSuccess)
    }

    override fun peripheralManager(peripheral: CBPeripheralManager, didReceiveWriteRequests: List<*>) {
        // 한 묶음의 요청에는 한 번만 답한다. 16바이트 한 번이 아니면 거절한다.
        val first = didReceiveWriteRequests.firstOrNull() as? CBATTRequest ?: return
        val value = first.value?.toByteArray()
        val respond = { accepted: Boolean -> peripheral.respondToRequest(first, if (accepted) CBATTErrorSuccess else CBATTErrorWriteNotPermitted) }
        if (didReceiveWriteRequests.size == 1 && first.characteristic.UUID == PROOF && value != null) {
            service.write(first.offset.toInt(), value, respond)
        } else {
            respond(false)
        }
    }
}

private class Central : NSObject(), CBCentralManagerDelegateProtocol {
    val state = CompletableDeferred<ProximityException.Reason?>()
    val found = Channel<CBPeripheral>(Channel.CONFLATED)
    val failed = CompletableDeferred<ProximityException>()
    private var current: Connection? = null

    override fun centralManagerDidUpdateState(central: CBCentralManager) = state.update(central.state, failed)

    override fun centralManager(central: CBCentralManager, didDiscoverPeripheral: CBPeripheral, advertisementData: Map<Any?, *>, RSSI: NSNumber) {
        found.trySend(didDiscoverPeripheral)
    }

    override fun centralManager(central: CBCentralManager, didConnectPeripheral: CBPeripheral) {
        current?.takeIf { it.peripheral == didConnectPeripheral }?.connected()
    }

    @ObjCSignatureOverride
    override fun centralManager(central: CBCentralManager, didFailToConnectPeripheral: CBPeripheral, error: NSError?) {
        current?.takeIf { it.peripheral == didFailToConnectPeripheral }?.disconnected()
    }

    @ObjCSignatureOverride
    override fun centralManager(central: CBCentralManager, didDisconnectPeripheral: CBPeripheral, error: NSError?) {
        current?.takeIf { it.peripheral == didDisconnectPeripheral }?.disconnected()
    }

    suspend fun connect(manager: CBCentralManager, peripheral: CBPeripheral, serviceUuid: CBUUID): ProximityConnection {
        val connection = Connection(manager, peripheral)
        current = connection
        try {
            connection.open(serviceUuid)
        } catch (e: Throwable) {
            connection.close()
            throw e
        }
        return connection
    }
}

/** 한 번에 한 GATT 동작만 건다. 끊기면 걸린 동작이 실패한다. */
private class Connection(private val manager: CBCentralManager, val peripheral: CBPeripheral) : ProximityConnection {
    private val callbacks = PeripheralCallbacks()
    private var challenge: CBCharacteristic? = null
    private var proof: CBCharacteristic? = null
    private val disconnect = CompletableDeferred<Unit>()

    suspend fun open(serviceUuid: CBUUID) {
        peripheral.delegate = callbacks
        operation { manager.connectPeripheral(peripheral, null) }
        operation { peripheral.discoverServices(listOf(serviceUuid)) }
        val service = peripheral.services?.filterIsInstance<CBService>()?.firstOrNull { it.UUID == serviceUuid } ?: throw failure()
        operation { peripheral.discoverCharacteristics(listOf(CHALLENGE, PROOF), service) }
        val characteristics = service.characteristics?.filterIsInstance<CBCharacteristic>().orEmpty()
        challenge = characteristics.firstOrNull { it.UUID == CHALLENGE } ?: throw failure()
        proof = characteristics.firstOrNull { it.UUID == PROOF } ?: throw failure()
    }

    // 긴 값은 Core Bluetooth 가 offset 으로 나눠 읽어 한 번에 준다.
    override suspend fun readChallenge(): ByteArray =
        operation { peripheral.readValueForCharacteristic(checkNotNull(challenge)) }?.toByteArray() ?: throw failure()

    override suspend fun writeProof(proof: ByteArray) {
        operation { peripheral.writeValue(proof.toNSData(), checkNotNull(this.proof), CBCharacteristicWriteWithResponse) }
    }

    private suspend fun operation(start: () -> Unit): NSData? {
        val next = CompletableDeferred<NSData?>()
        callbacks.pending = next
        start()
        return next.await()
    }

    fun connected() = callbacks.complete(null)

    fun disconnected() {
        disconnect.complete(Unit)
        callbacks.fail()
    }

    override suspend fun close() {
        peripheral.delegate = null
        if (manager.state != CBManagerStatePoweredOn) return
        val connected = peripheral.state != CBPeripheralStateDisconnected
        manager.cancelPeripheralConnection(peripheral)
        if (connected) awaitDisconnected(disconnect)
    }
}

private class PeripheralCallbacks : NSObject(), CBPeripheralDelegateProtocol {
    var pending = CompletableDeferred<NSData?>()

    fun complete(error: NSError?, value: NSData? = null) {
        if (error == null) pending.complete(value) else fail()
    }

    fun fail() {
        pending.completeExceptionally(failure())
    }

    override fun peripheral(peripheral: CBPeripheral, didDiscoverServices: NSError?) = complete(didDiscoverServices)

    @ObjCSignatureOverride
    override fun peripheral(peripheral: CBPeripheral, didDiscoverCharacteristicsForService: CBService, error: NSError?) = complete(error)

    @ObjCSignatureOverride
    override fun peripheral(peripheral: CBPeripheral, didUpdateValueForCharacteristic: CBCharacteristic, error: NSError?) =
        complete(error, didUpdateValueForCharacteristic.value)

    @ObjCSignatureOverride
    override fun peripheral(peripheral: CBPeripheral, didWriteValueForCharacteristic: CBCharacteristic, error: NSError?) = complete(error)
}

@OptIn(BetaInteropApi::class)
private fun ByteArray.toNSData(): NSData =
    if (isEmpty()) NSData() else usePinned { NSData.create(bytes = it.addressOf(0), length = size.convert()) }

private fun NSData.toByteArray(): ByteArray = ByteArray(length.toInt()).also { out ->
    if (out.isNotEmpty()) out.usePinned { memcpy(it.addressOf(0), this.bytes, this.length) }
}
