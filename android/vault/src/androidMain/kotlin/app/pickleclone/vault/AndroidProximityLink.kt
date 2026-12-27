package app.pickleclone.vault

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattServer
import android.bluetooth.BluetoothGattServerCallback
import android.bluetooth.BluetoothGattService
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import android.os.ParcelUuid
import android.provider.Settings
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel

private val CHALLENGE = UUID.fromString(VaultTransfer.CHALLENGE_CHARACTERISTIC)
private val PROOF = UUID.fromString(VaultTransfer.PROOF_CHARACTERISTIC)

/**
 * 블루투스 LE. 권한은 부르는 쪽이 먼저 묻는다(없으면 [ProximityException.Reason.PERMISSION]).
 * 권한 선언은 옮기기 화면과 함께 manifest 에 넣는다.
 */
@SuppressLint("MissingPermission") // 시작할 때 require… 로 확인하고, 도중에 거둬진 권한은 SecurityException 으로 받는다.
class AndroidProximityLink(context: Context) : ProximityLink {
    private val context = context.applicationContext
    private val manager = this.context.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager?

    override suspend fun advertise(serviceUuid: String, service: ProximityService) = guarded {
        val manager = ready(Manifest.permission.BLUETOOTH_ADVERTISE, Manifest.permission.BLUETOOTH_CONNECT)
        val advertiser = manager.adapter.bluetoothLeAdvertiser ?: unsupported()
        val uuid = UUID.fromString(serviceUuid)
        val added = CompletableDeferred<Int>()
        // 시작 실패와 확인 가운데 먼저 온 것으로 끝난다.
        val failed = CompletableDeferred<ProximityException>()
        var server: BluetoothGattServer? = null

        val callback = object : BluetoothGattServerCallback() {
            override fun onServiceAdded(status: Int, service: BluetoothGattService) {
                added.complete(status)
            }

            override fun onCharacteristicReadRequest(device: BluetoothDevice, requestId: Int, offset: Int, characteristic: BluetoothGattCharacteristic) {
                val value = if (characteristic.uuid == CHALLENGE) service.read(offset) else null
                val status = when {
                    value != null -> BluetoothGatt.GATT_SUCCESS
                    characteristic.uuid == CHALLENGE -> BluetoothGatt.GATT_INVALID_OFFSET
                    else -> BluetoothGatt.GATT_READ_NOT_PERMITTED
                }
                server?.sendResponse(device, requestId, status, offset, value)
            }

            override fun onCharacteristicWriteRequest(
                device: BluetoothDevice,
                requestId: Int,
                characteristic: BluetoothGattCharacteristic,
                preparedWrite: Boolean,
                responseNeeded: Boolean,
                offset: Int,
                value: ByteArray?,
            ) {
                // 16바이트는 기본 MTU 에 들어가 나눠 쓸 일이 없다. 응답 없는 쓰기도 받지 않는다.
                val respond = { accepted: Boolean ->
                    if (responseNeeded) {
                        server?.sendResponse(device, requestId, if (accepted) BluetoothGatt.GATT_SUCCESS else BluetoothGatt.GATT_WRITE_NOT_PERMITTED, offset, null)
                    }
                }
                if (characteristic.uuid == PROOF && !preparedWrite && responseNeeded && value != null) {
                    service.write(offset, value, respond)
                } else {
                    respond(false)
                }
            }

            override fun onExecuteWrite(device: BluetoothDevice, requestId: Int, execute: Boolean) {
                server?.sendResponse(device, requestId, BluetoothGatt.GATT_WRITE_NOT_PERMITTED, 0, null)
            }
        }
        val advertising = object : AdvertiseCallback() {
            override fun onStartFailure(errorCode: Int) {
                val reason = if (errorCode == ADVERTISE_FAILED_FEATURE_UNSUPPORTED) ProximityException.Reason.UNSUPPORTED else ProximityException.Reason.FAILED
                failed.complete(ProximityException(reason))
            }
        }

        val opened = manager.openGattServer(context, callback) ?: unsupported()
        server = opened
        val off = watchOff(manager, failed)
        try {
            val gattService = BluetoothGattService(uuid, BluetoothGattService.SERVICE_TYPE_PRIMARY)
            gattService.addCharacteristic(
                BluetoothGattCharacteristic(CHALLENGE, BluetoothGattCharacteristic.PROPERTY_READ, BluetoothGattCharacteristic.PERMISSION_READ),
            )
            gattService.addCharacteristic(
                BluetoothGattCharacteristic(PROOF, BluetoothGattCharacteristic.PROPERTY_WRITE, BluetoothGattCharacteristic.PERMISSION_WRITE),
            )
            if (!opened.addService(gattService) || added.await() != BluetoothGatt.GATT_SUCCESS) failure()
            advertiser.startAdvertising(
                AdvertiseSettings.Builder()
                    .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
                    .setConnectable(true)
                    .setTimeout(0)
                    .build(),
                AdvertiseData.Builder()
                    .setIncludeDeviceName(false)
                    .setIncludeTxPowerLevel(false)
                    .addServiceUuid(ParcelUuid(uuid))
                    .build(),
                advertising,
            )
            service.awaitVerifiedOr(failed)
        } finally {
            context.unregisterReceiver(off)
            runCatching { advertiser.stopAdvertising(advertising) }
            runCatching { opened.close() }
        }
    }

    override suspend fun scan(serviceUuid: String, exchange: suspend (ProximityPeer) -> Boolean) = guarded {
        val manager = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            ready(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
        } else {
            ready(Manifest.permission.ACCESS_FINE_LOCATION).also { requireLocationOn() }
        }
        val scanner = manager.adapter.bluetoothLeScanner ?: unsupported()
        val found = Channel<BluetoothDevice>(Channel.CONFLATED)
        val failed = CompletableDeferred<ProximityException>()
        val callback = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) {
                found.trySend(result.device)
            }

            override fun onScanFailed(errorCode: Int) {
                failed.complete(ProximityException(ProximityException.Reason.FAILED))
            }
        }
        scanner.startScan(
            listOf(ScanFilter.Builder().setServiceUuid(ParcelUuid.fromString(serviceUuid)).build()),
            ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(),
            callback,
        )
        val off = watchOff(manager, failed)
        try {
            untilFailure(failed) { exchangeWithFound(found, { connect(it, UUID.fromString(serviceUuid)) }, exchange) }
        } finally {
            context.unregisterReceiver(off)
            runCatching { scanner.stopScan(callback) }
        }
    }

    private suspend fun connect(device: BluetoothDevice, serviceUuid: UUID): ProximityConnection {
        val connection = GattConnection()
        try {
            connection.open(device, serviceUuid)
        } catch (e: Throwable) {
            connection.close()
            throw e
        }
        return connection
    }

    /** 한 번에 한 GATT 동작만 건다. 끊기면 걸린 동작이 실패한다. */
    private inner class GattConnection : BluetoothGattCallback(), ProximityConnection {
        private var gatt: BluetoothGatt? = null

        @Volatile
        private var pending = CompletableDeferred<ByteArray>()
        private var challenge: BluetoothGattCharacteristic? = null
        private var proof: BluetoothGattCharacteristic? = null

        suspend fun open(device: BluetoothDevice, serviceUuid: UUID) {
            operation { gatt = device.connectGatt(context, false, this, BluetoothDevice.TRANSPORT_LE); gatt != null }
            val gatt = gatt ?: failure()
            operation { gatt.discoverServices() }
            val service = gatt.getService(serviceUuid) ?: failure()
            challenge = service.getCharacteristic(CHALLENGE) ?: failure()
            proof = service.getCharacteristic(PROOF) ?: failure()
        }

        override suspend fun readChallenge(): ByteArray = operation { checkNotNull(gatt).readCharacteristic(challenge) }

        @Suppress("DEPRECATION") // API 33 미만에도 있는 쓰기
        override suspend fun writeProof(proof: ByteArray) {
            operation {
                val characteristic = checkNotNull(this.proof)
                characteristic.writeType = BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
                characteristic.value = proof
                checkNotNull(gatt).writeCharacteristic(characteristic)
            }
        }

        private suspend fun operation(start: () -> Boolean): ByteArray {
            val next = CompletableDeferred<ByteArray>()
            pending = next
            if (!start()) failure()
            return next.await()
        }

        private fun complete(status: Int, value: ByteArray = ByteArray(0)) {
            if (status == BluetoothGatt.GATT_SUCCESS) pending.complete(value) else pending.completeExceptionally(ProximityException(ProximityException.Reason.FAILED))
        }

        override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
            if (newState == BluetoothProfile.STATE_CONNECTED) complete(status)
            if (newState == BluetoothProfile.STATE_DISCONNECTED) complete(BluetoothGatt.GATT_FAILURE)
        }

        override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) = complete(status)

        // 긴 값은 스택이 offset 으로 나눠 읽어 한 번에 준다.
        @Deprecated("Deprecated in Java")
        @Suppress("DEPRECATION")
        override fun onCharacteristicRead(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) =
            complete(status, characteristic.value ?: ByteArray(0))

        override fun onCharacteristicWrite(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) = complete(status)

        override suspend fun close() {
            gatt?.let {
                runCatching { it.disconnect() }
                runCatching { it.close() }
            }
            gatt = null
        }
    }

    /** 블루투스가 꺼지면 [failed] 를 `OFF` 로 채운다. 돌려준 receiver 는 부른 쪽이 푼다. */
    private fun watchOff(manager: BluetoothManager, failed: CompletableDeferred<ProximityException>): BroadcastReceiver {
        val off = { failed.complete(ProximityException(ProximityException.Reason.OFF)) }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                val state = intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR)
                if (state == BluetoothAdapter.STATE_TURNING_OFF || state == BluetoothAdapter.STATE_OFF) off()
            }
        }
        context.registerReceiver(receiver, IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED))
        // 등록하기 전에 꺼졌으면 알림이 오지 않는다.
        if (!manager.adapter.isEnabled) off()
        return receiver
    }

    private fun ready(vararg permissions: String): BluetoothManager {
        val manager = manager ?: unsupported()
        if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE) || manager.adapter == null) unsupported()
        // 11 이하의 BLUETOOTH·BLUETOOTH_ADMIN 은 설치 때 허용이라 광고의 새 권한 둘은 12 이상에서만 본다.
        val needed = permissions.filter { Build.VERSION.SDK_INT >= Build.VERSION_CODES.S || it == Manifest.permission.ACCESS_FINE_LOCATION }
        if (needed.any { context.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }) throw ProximityException(ProximityException.Reason.PERMISSION)
        if (!manager.adapter.isEnabled) throw ProximityException(ProximityException.Reason.OFF)
        return manager
    }

    private fun requireLocationOn() {
        val on = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            (context.getSystemService(Context.LOCATION_SERVICE) as LocationManager).isLocationEnabled
        } else {
            @Suppress("DEPRECATION")
            Settings.Secure.getInt(context.contentResolver, Settings.Secure.LOCATION_MODE, Settings.Secure.LOCATION_MODE_OFF) != Settings.Secure.LOCATION_MODE_OFF
        }
        if (!on) throw ProximityException(ProximityException.Reason.LOCATION_OFF)
    }

    private inline fun <R> guarded(block: () -> R): R = try {
        block()
    } catch (_: SecurityException) {
        throw ProximityException(ProximityException.Reason.PERMISSION)
    }

    private fun unsupported(): Nothing = throw ProximityException(ProximityException.Reason.UNSUPPORTED)

    private fun failure(): Nothing = throw ProximityException(ProximityException.Reason.FAILED)
}
