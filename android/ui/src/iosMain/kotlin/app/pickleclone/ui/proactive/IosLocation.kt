@file:OptIn(ExperimentalForeignApi::class)

package app.pickleclone.ui.proactive

import app.pickleclone.protocol.PhoneLocation
import kotlin.coroutines.resume
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.useContents
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import platform.CoreLocation.CLLocation
import platform.CoreLocation.CLLocationManager
import platform.CoreLocation.CLLocationManagerDelegateProtocol
import platform.CoreLocation.kCLAuthorizationStatusAuthorizedAlways
import platform.CoreLocation.kCLAuthorizationStatusAuthorizedWhenInUse
import platform.CoreLocation.kCLAuthorizationStatusNotDetermined
import platform.CoreLocation.kCLLocationAccuracyHundredMeters
import platform.Foundation.NSError
import platform.darwin.NSObject

private const val LOCATION_WAIT_MS = 10_000L

/** `CLLocationManager` 는 메인에서 만들고 부른다. */
class IosLocation : NSObject(), CLLocationManagerDelegateProtocol {
    private val manager = CLLocationManager()
    private var authorized: (() -> Unit)? = null
    private val waiting = mutableListOf<(PhoneLocation?) -> Unit>()

    init {
        manager.delegate = this
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    fun allowed() = manager.authorizationStatus.let { it == kCLAuthorizationStatusAuthorizedWhenInUse || it == kCLAuthorizationStatusAuthorizedAlways }

    /** 이미 답한 권한은 다시 묻지 않고 바로 [done]. */
    fun authorize(done: () -> Unit) {
        if (manager.authorizationStatus != kCLAuthorizationStatusNotDetermined) return done()
        authorized = done
        manager.requestWhenInUseAuthorization()
    }

    suspend fun current(): PhoneLocation? = withContext(Dispatchers.Main) {
        withTimeoutOrNull(LOCATION_WAIT_MS) {
            suspendCancellableCoroutine { next ->
                val answer: (PhoneLocation?) -> Unit = { next.resume(it) }
                waiting += answer
                next.invokeOnCancellation { waiting -= answer }
                manager.requestLocation()
            }
        }
    }

    private fun answer(found: PhoneLocation?) {
        val asked = waiting.toList()
        waiting.clear()
        asked.forEach { it(found) }
    }

    override fun locationManagerDidChangeAuthorization(manager: CLLocationManager) {
        // 만든 직후에도 불린다. 아직 답이 없으면 기다린다.
        if (manager.authorizationStatus == kCLAuthorizationStatusNotDetermined) return
        authorized?.invoke()
        authorized = null
    }

    override fun locationManager(manager: CLLocationManager, didUpdateLocations: List<*>) {
        val last = didUpdateLocations.lastOrNull() as? CLLocation
        answer(last?.let { found -> found.coordinate.useContents { PhoneLocation(latitude, longitude, found.horizontalAccuracy) } })
    }

    override fun locationManager(manager: CLLocationManager, didFailWithError: NSError) = answer(null)
}
