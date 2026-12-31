package app.pickleclone

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.IntentCompat
import app.pickleclone.ui.Incoming
import app.pickleclone.ui.sharedSources

private const val TEXT_MAX = 20_000

internal fun incomingOf(context: Context, intent: Intent): Incoming? = when (intent.action) {
    // 다른 앱도 이 action 으로 부를 수 있어 바로 걸지 않고 묻는다.
    Intent.ACTION_ASSIST -> Incoming.Call
    Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> {
        val uris = if (intent.action == Intent.ACTION_SEND) {
            listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
        } else {
            IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
        }
        val files = sharedSources(context, uris)
        val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty()
        val body = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty()
        val text = listOf(subject.takeUnless { it in body }.orEmpty(), body).filter { it.isNotBlank() }.joinToString("\n").take(TEXT_MAX)
        Incoming.Draft(text, files).takeIf { text.isNotEmpty() || files.isNotEmpty() }
    }
    else -> null
}
