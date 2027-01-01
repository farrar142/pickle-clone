package app.pickleclone.push

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import app.pickleclone.PickleApp
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.PickleApi
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** 알림의 「답장」. 보내면 알림을 거두고, 보내지 못하면 그 자리에 알린다. */
class ReplyReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(KEY_TEXT)?.toString()?.trim().orEmpty()
        val tag = intent.getStringExtra(EXTRA_TAG) ?: return
        val id = intent.getIntExtra(EXTRA_ID, 0)
        if (text.isEmpty()) return
        val app = context.applicationContext as PickleApp
        val pending = goAsync()
        CoroutineScope(Dispatchers.Main.immediate).launch {
            try {
                if (send(app.api, app.sessions, text)) NotificationManagerCompat.from(context).cancel(tag, id)
                else PushNotifier(context).replyFailed(tag, id)
            } finally {
                pending?.finish()
            }
        }
    }

    companion object {
        const val KEY_TEXT = "reply"
        const val EXTRA_TAG = "tag"
        const val EXTRA_ID = "id"

        /** receiver 가 살아 있는 시간 안. */
        private const val LIMIT_MS = 8_000L

        internal suspend fun send(api: PickleApi, sessions: SessionManager, text: String): Boolean {
            val clientId = UUID.randomUUID().toString()
            return withTimeoutOrNull(LIMIT_MS) { sessions.authorized { api.sendReply(it, text, clientId) } } is ApiResult.Ok
        }
    }
}
