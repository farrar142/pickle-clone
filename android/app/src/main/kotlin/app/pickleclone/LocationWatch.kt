package app.pickleclone

import android.Manifest
import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import app.pickleclone.protocol.LocationReports
import app.pickleclone.protocol.PHONE_LOCATION_BACKGROUND
import app.pickleclone.protocol.PhoneLocation
import app.pickleclone.protocol.LOCATION_PLACE_METERS
import app.pickleclone.protocol.fenceStep
import app.pickleclone.protocol.reportLocation
import app.pickleclone.ui.proactive.AndroidPhoneData
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingEvent
import com.google.android.gms.location.GeofencingRequest
import com.google.android.gms.location.LocationServices
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

private const val FENCE = "here"
private const val DWELL_MS = 10 * 60_000
private const val RESPONSE_MS = 5 * 60_000

/**
 * 백그라운드 위치(명세 21 §16.29). 지금 있는 곳에 지오펜스 하나를 두어 배터리를 아낀다.
 * 울타리는 휴대폰을 다시 켜면 없어져 다시 친다.
 */
class LocationWatch(private val context: Context) {
    private val prefs = context.getSharedPreferences("pickle_location", Context.MODE_PRIVATE)
    private val client by lazy { LocationServices.getGeofencingClient(context) }
    val reports = LocationReports({ prefs.getString("reports", null) }, { prefs.edit().putString("reports", it).apply() })

    private val intent: PendingIntent
        get() {
            val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
            return PendingIntent.getBroadcast(context, 0, Intent(context, LocationReceiver::class.java), PendingIntent.FLAG_UPDATE_CURRENT or mutable)
        }

    private var anchor: PhoneLocation?
        get() = prefs.getString("anchor", null)?.split(';')?.let { (lat, lng) -> PhoneLocation(lat.toDouble(), lng.toDouble()) }
        set(value) {
            prefs.edit().putString("anchor", value?.let { "${it.lat};${it.lng}" }).apply()
        }

    private var arrived: Boolean
        get() = prefs.getBoolean("arrived", false)
        set(value) {
            prefs.edit().putBoolean("arrived", value).apply()
        }

    /** 켠 곳은 이미 머무는 곳이라 알리지 않는다. 앱을 열 때도 불러, 이미 친 울타리는 다시 친다. */
    suspend fun start(here: suspend () -> PhoneLocation?) {
        if (anchor != null) return rearm()
        val where = here() ?: return
        arrived = true
        arm(where)
    }

    fun stop() {
        client.removeGeofences(intent)
        prefs.edit().clear().apply()
    }

    fun rearm() {
        anchor?.let(::arm)
    }

    @SuppressLint("MissingPermission")
    private fun arm(where: PhoneLocation) {
        anchor = where
        if (context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) return
        val fence = Geofence.Builder()
            .setRequestId(FENCE)
            .setCircularRegion(where.lat, where.lng, LOCATION_PLACE_METERS.toFloat())
            .setExpirationDuration(Geofence.NEVER_EXPIRE)
            .setTransitionTypes(Geofence.GEOFENCE_TRANSITION_EXIT or Geofence.GEOFENCE_TRANSITION_DWELL)
            .setLoiteringDelay(DWELL_MS)
            .setNotificationResponsiveness(RESPONSE_MS)
            .build()
        val request = GeofencingRequest.Builder()
            .setInitialTrigger(if (arrived) 0 else GeofencingRequest.INITIAL_TRIGGER_DWELL)
            .addGeofence(fence)
            .build()
        client.addGeofences(request, intent)
    }

    /** 벗어났거나 머물렀다. 알릴 일을 돌려준다. */
    fun moved(exited: Boolean, where: PhoneLocation): String? {
        val (event, stays) = fenceStep(exited, arrived)
        arrived = stays
        if (exited) arm(where)
        return event?.let { reports.event(where, it) }
    }
}

class LocationReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext as PickleApp
        if (PHONE_LOCATION_BACKGROUND !in AndroidPhoneData(app).enabled) return
        val watch = LocationWatch(app)
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) return watch.rearm()
        val fence = GeofencingEvent.fromIntent(intent)?.takeUnless { it.hasError() } ?: return
        val found = fence.triggeringLocation ?: return
        val where = PhoneLocation(found.latitude, found.longitude)
        val event = watch.moved(fence.geofenceTransition == Geofence.GEOFENCE_TRANSITION_EXIT, where) ?: return
        val pending = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                app.sessions.authorized { app.api.reportLocation(it, where, event) }
            } finally {
                pending.finish()
            }
        }
    }
}
