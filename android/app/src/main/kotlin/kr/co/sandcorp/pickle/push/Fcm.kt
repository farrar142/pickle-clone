package kr.co.sandcorp.pickle.push

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import kr.co.sandcorp.pickle.PickleApp

/** google-services.json 이 없는 빌드는 FirebaseApp 이 없다 → 토큰도 푸시도 없다. */
object Fcm {
    fun enabled(context: Context): Boolean = FirebaseApp.getApps(context).isNotEmpty()

    suspend fun token(context: Context): String? {
        if (!enabled(context)) return null
        return suspendCancellableCoroutine { cont ->
            FirebaseMessaging.getInstance().getToken().addOnCompleteListener { cont.resume(if (it.isSuccessful) it.result else null) }
        }
    }
}

class PickleMessagingService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        TaskDoneNotifier(this).handle(message.data)
    }

    override fun onNewToken(token: String) {
        (application as PickleApp).controller.launch { syncPushToken(token) }
    }
}
