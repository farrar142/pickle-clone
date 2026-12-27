package app.pickleclone.storage

import kotlin.coroutines.resume
import kotlinx.cinterop.*
import kotlinx.coroutines.suspendCancellableCoroutine
import platform.Foundation.NSError
import platform.LocalAuthentication.LAContext
import platform.LocalAuthentication.LAErrorPasscodeNotSet
import platform.LocalAuthentication.LAPolicyDeviceOwnerAuthentication

/** 기기 잠금(생체 또는 암호). Face ID 는 `NSFaceIDUsageDescription` 이 있는 앱에서 쓴다. */
object DeviceLock {
    /** 화면 잠금이 걸려 있는가. 「없다」고 확실할 때만 `false` 다. */
    fun isSecure(): Boolean = memScoped {
        val error = alloc<ObjCObjectVar<NSError?>>()
        LAContext().canEvaluatePolicy(LAPolicyDeviceOwnerAuthentication, error.ptr) || error.value?.code != LAErrorPasscodeNotSet
    }

    /** 잠금을 풀면 `true`. 취소·실패는 `false`. 화면 잠금이 없는 기기를 통과시킬지는 [isSecure] 로 부르는 쪽이 정한다. */
    suspend fun unlock(reason: String): Boolean = suspendCancellableCoroutine { continuation ->
        val context = LAContext()
        continuation.invokeOnCancellation { context.invalidate() }
        context.evaluatePolicy(LAPolicyDeviceOwnerAuthentication, localizedReason = reason) { success, _ -> continuation.resume(success) }
    }
}
