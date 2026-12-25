package app.pickleclone

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.SessionManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * 시간대가 바뀌면 서버에 알린다(명세 06 §11). 서버는 요청의 `X-Time-Zone` 으로만 시간대를 알아서,
 * 앱을 열기 전에는 앞 시간대로 밤·아침을 센다.
 */
class TimeZoneReceiver(
    private val signedIn: (Context) -> Boolean = { (it.applicationContext as PickleApp).sessions.current() != null },
) : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_TIMEZONE_CHANGED || !signedIn(context)) return
        TimeZoneJob.schedule(context)
    }
}

/** 연결이 있을 때 돈다. 오프라인이면 연결될 때까지, 다시 켠 뒤에도 남는다. 같은 번호라 여러 번 바뀌어도 한 번만 보낸다. */
class TimeZoneJob : JobService() {
    private var running: Job? = null

    override fun onStartJob(params: JobParameters): Boolean {
        val app = application as PickleApp
        running = CoroutineScope(Dispatchers.Main.immediate).launch {
            jobFinished(params, !reportTimeZone(app.sessions, app.api))
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        running?.cancel()
        return true
    }

    companion object {
        const val ID = 1101

        fun schedule(context: Context) {
            val job = JobInfo.Builder(ID, ComponentName(context, TimeZoneJob::class.java))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true)
                .build()
            context.getSystemService(JobScheduler::class.java).schedule(job)
        }
    }
}

/**
 * 가벼운 조회 하나를 보낸다. 시간대는 머리말로 함께 간다.
 *
 * @return 끝났으면 true. 닿지 못했으면 false 라 다시 한다.
 */
suspend fun reportTimeZone(sessions: SessionManager, api: PickleApi): Boolean {
    if (sessions.current() == null) return true
    return when (val r = sessions.authorized { api.me(it) }) {
        is ApiResult.Ok -> true
        // 401 인데 로그인이 남아 있으면 토큰을 갱신하지 못한 것이다.
        is ApiResult.Failure -> sessions.current() == null || (r.status != 401 && r.status != 429 && r.status < 500)
        is ApiResult.NetworkError -> false
    }
}
