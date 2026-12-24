package app.pickleclone.push

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import app.pickleclone.protocol.FirebaseValues

/**
 * `self` 앱은 google-services.json 없이 빌드한다. 붙은 서버가 준 값을 저장해 두고 그것으로 Firebase 를 시작한다.
 * 이미 시작한 뒤에 바뀐 값은 앱을 다시 켤 때 쓴다.
 */
object SelfFirebase {
    private const val PREFS = "self_firebase"

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun load(context: Context) {
        val p = prefs(context)
        start(
            context,
            FirebaseValues(
                projectId = p.getString("projectId", null) ?: return,
                appId = p.getString("appId", null) ?: return,
                apiKey = p.getString("apiKey", null) ?: return,
                senderId = p.getString("senderId", null) ?: return,
            ),
        )
    }

    /** 서버의 답. null 이면 서버가 FCM 을 쓰지 않는다. */
    fun save(context: Context, values: FirebaseValues?) {
        val edit = prefs(context).edit().clear()
        if (values != null) {
            edit.putString("projectId", values.projectId).putString("appId", values.appId)
                .putString("apiKey", values.apiKey).putString("senderId", values.senderId)
        }
        edit.apply()
        if (values != null) start(context, values) else FirebaseApp.getApps(context).forEach { it.delete() }
    }

    private fun start(context: Context, v: FirebaseValues) {
        if (FirebaseApp.getApps(context).isNotEmpty()) return
        // 값이 틀려도 앱은 떠야 한다.
        runCatching {
            FirebaseApp.initializeApp(
                context,
                FirebaseOptions.Builder().setProjectId(v.projectId).setApplicationId(v.appId).setApiKey(v.apiKey).setGcmSenderId(v.senderId).build(),
            )
        }
    }
}
