package app.pickleclone.push

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import app.pickleclone.PickleApp
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull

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

/** 푸시를 받은 자리가 쓸 수 있는 시간 안. */
private const val BACKGROUND_LIMIT_MS = 8_000L

class PickleMessagingService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        // 로그인하지 않은 기기에 온 푸시는 버린다.
        if ((application as PickleApp).sessions.current() == null) return
        PushNotifier(this).handle(message.data)
        // 푸시로 깨어난 것이 이 앱의 백그라운드 동기화다.
        // 이 함수가 돌아가면 프로세스가 멈출 수 있어 끝날 때까지 기다린다.
        val app = application as PickleApp
        val renewed = CompletableDeferred<Unit>()
        app.controller.launch { try { app.vault.onBackground() } finally { renewed.complete(Unit) } }
        runBlocking { withTimeoutOrNull(BACKGROUND_LIMIT_MS) { renewed.await() } }
    }

    override fun onNewToken(token: String) {
        (application as PickleApp).controller.launch { syncPushToken(token) }
    }
}
