package app.pickleclone.protocol

import okhttp3.OkHttpClient
import java.util.TimeZone
import java.util.concurrent.TimeUnit

/** 전송 시간 값. 읽기·쓰기 제한은 전체 시간이 아니라 아무것도 오가지 않는 시간이다. */
object HttpDefaults {
    const val CONNECT_TIMEOUT_MILLIS = 10_000L
    const val SOCKET_TIMEOUT_MILLIS = 10_000L

    /** WebSocket ping(NPMplus 읽기 제한 60초 안). */
    const val PING_INTERVAL_MILLIS = 20_000L
}

/** 서버로 가는 모든 요청에 기기의 시간대(`X-Time-Zone`, IANA 이름)를 싣는다(명세 06 §11). 요청마다 다시 읽는다. */
fun pickleHttpClient(
    socketTimeoutMillis: Long = HttpDefaults.SOCKET_TIMEOUT_MILLIS,
    zone: () -> String = { TimeZone.getDefault().id },
): OkHttpClient =
    OkHttpClient.Builder()
        .connectTimeout(HttpDefaults.CONNECT_TIMEOUT_MILLIS, TimeUnit.MILLISECONDS)
        .readTimeout(socketTimeoutMillis, TimeUnit.MILLISECONDS)
        .writeTimeout(socketTimeoutMillis, TimeUnit.MILLISECONDS)
        .addInterceptor { chain -> chain.proceed(chain.request().newBuilder().header("X-Time-Zone", zone()).build()) }
        .build()
