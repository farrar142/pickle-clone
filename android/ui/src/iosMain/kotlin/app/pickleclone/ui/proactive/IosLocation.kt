@file:OptIn(ExperimentalForeignApi::class)

package app.pickleclone.ui.proactive

import app.pickleclone.protocol.LOCATION_ARRIVE
import app.pickleclone.protocol.LOCATION_LEAVE
import app.pickleclone.protocol.LOCATION_MOVE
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
import platform.CoreLocation.CLVisit
import platform.CoreLocation.startMonitoringVisits
import platform.CoreLocation.stopMonitoringVisits
import platform.CoreLocation.kCLAuthorizationStatusAuthorizedAlways
import platform.CoreLocation.kCLAuthorizationStatusAuthorizedWhenInUse
import platform.CoreLocation.kCLAuthorizationStatusNotDetermined
import platform.CoreLocation.kCLLocationAccuracyHundredMeters
import platform.Foundation.NSError
import platform.Foundation.NSNotificationCenter
import platform.Foundation.NSOperationQueue
import platform.Foundation.timeIntervalSinceNow
import platform.UIKit.UIApplicationDidBecomeActiveNotification
import platform.UIKit.UIApplicationWillResignActiveNotification
import platform.darwin.DISPATCH_TIME_NOW
import platform.darwin.NSObject
import platform.darwin.dispatch_after
import platform.darwin.dispatch_get_main_queue
import platform.darwin.dispatch_time

private const val LOCATION_WAIT_MS = 10_000L
private const val DIALOG_WAIT_NANOS = 1_000_000_000L
private const val YEAR_SECONDS = 365.0 * 24 * 60 * 60

/** `CLLocationManager` 는 메인에서 만들고 부른다. */
class IosLocation : NSObject(), CLLocationManagerDelegateProtocol {
    private val manager = CLLocationManager()
    private var authorized: (() -> Unit)? = null
    private val waiting = mutableListOf<(PhoneLocation?) -> Unit>()
    private val observers = mutableListOf<Any>()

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

    fun alwaysAllowed() = manager.authorizationStatus == kCLAuthorizationStatusAuthorizedAlways

    /** 「앱을 쓰는 동안」 뒤에 한 번 더 묻는다. */
    fun authorizeAlways(done: () -> Unit) {
        // 「항상」은 「쓰는 동안」에서만 올려 묻는다.
        if (manager.authorizationStatus != kCLAuthorizationStatusAuthorizedWhenInUse) return done()
        authorized = done
        // 「쓰는 동안만」을 고르면 권한이 바뀌지 않아 창이 닫히는 것으로 답을 안다. 이미 물은 적이 있으면 창이 뜨지 않는다.
        var shown = false
        observe(UIApplicationWillResignActiveNotification) { shown = true }
        observe(UIApplicationDidBecomeActiveNotification) { finish() }
        manager.requestAlwaysAuthorization()
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, DIALOG_WAIT_NANOS), dispatch_get_main_queue()) { if (!shown) finish() }
    }

    private fun observe(name: String?, block: () -> Unit) {
        observers += NSNotificationCenter.defaultCenter.addObserverForName(name, null, NSOperationQueue.mainQueue) { _ -> block() }
    }

    private fun finish() {
        observers.forEach { NSNotificationCenter.defaultCenter.removeObserver(it) }
        observers.clear()
        val done = authorized
        authorized = null
        done?.invoke()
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
        finish()
    }

    override fun locationManager(manager: CLLocationManager, didUpdateLocations: List<*>) {
        val last = didUpdateLocations.lastOrNull() as? CLLocation
        answer(last?.let { found -> found.coordinate.useContents { PhoneLocation(latitude, longitude, found.horizontalAccuracy) } })
    }

    override fun locationManager(manager: CLLocationManager, didFailWithError: NSError) = answer(null)
}

/** 장소 도착·출발(방문)과 큰 이동. 앱이 꺼져 있어도 iOS 가 깨운다. */
class IosVisits(private val moved: (PhoneLocation, String) -> Unit) : NSObject(), CLLocationManagerDelegateProtocol {
    private val manager = CLLocationManager()

    init {
        manager.delegate = this
    }

    fun start() {
        if (manager.authorizationStatus != kCLAuthorizationStatusAuthorizedAlways) return
        manager.startMonitoringVisits()
        manager.startMonitoringSignificantLocationChanges()
    }

    fun stop() {
        manager.stopMonitoringVisits()
        manager.stopMonitoringSignificantLocationChanges()
    }

    override fun locationManager(manager: CLLocationManager, didVisit: CLVisit) {
        // 아직 떠나지 않은 방문의 떠난 때는 아주 먼 앞날이다.
        val event = if (didVisit.departureDate.timeIntervalSinceNow > YEAR_SECONDS) LOCATION_ARRIVE else LOCATION_LEAVE
        didVisit.coordinate.useContents { moved(PhoneLocation(latitude, longitude), event) }
    }

    override fun locationManager(manager: CLLocationManager, didUpdateLocations: List<*>) {
        val last = didUpdateLocations.lastOrNull() as? CLLocation ?: return
        last.coordinate.useContents { moved(PhoneLocation(latitude, longitude), LOCATION_MOVE) }
    }
}
