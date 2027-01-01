package app.pickleclone.push

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import app.pickleclone.PickleApp

/** google-services.json 이 없는 빌드는 FirebaseApp 이 없다 → 토큰도 푸시도 없다. */
object Fcm {
    fun enabled(context: Context): Boolean = FirebaseApp.getApps(context).isNotEmpty()

    suspend fun token(context: Context): String? {
        if (!enabled(context)) return null
        return suspendCancellableCoroutine { cont ->
            FirebaseMessaging.getInstance().getToken().addOnCompleteListener { cont.resume(if (it.isSuccessful) it.result else null) }
        }
    }

    fun deleteToken(context: Context) {
        if (enabled(context)) FirebaseMessaging.getInstance().deleteToken()
    }
}

class PickleMessagingService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        // 로그인하지 않은 기기에 온 푸시는 버린다.
        if ((application as PickleApp).sessions.current() == null) return
        PushNotifier(this).handle(message.data)
        // 푸시로 깨어난 것이 이 앱의 백그라운드 동기화다.
        (application as PickleApp).let { app -> app.controller.launch { app.vault.onBackground() } }
    }

    override fun onNewToken(token: String) {
        (application as PickleApp).controller.launch { syncPushToken(token) }
    }
}
