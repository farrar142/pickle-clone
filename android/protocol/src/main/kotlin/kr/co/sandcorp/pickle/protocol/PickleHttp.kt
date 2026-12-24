package kr.co.sandcorp.pickle.protocol

import okhttp3.OkHttpClient
import java.util.TimeZone

/** 서버로 가는 모든 요청에 기기의 시간대(`X-Time-Zone`, IANA 이름)를 싣는다(명세 06 §11). 요청마다 다시 읽는다. */
fun pickleHttpClient(pin: String? = ServerPin.fingerprint, zone: () -> String = { TimeZone.getDefault().id }): OkHttpClient =
    OkHttpClient.Builder()
        .addInterceptor { chain -> chain.proceed(chain.request().newBuilder().header("X-Time-Zone", zone()).build()) }
        .apply { if (pin != null) ServerPin.apply(this, pin) }
        .build()
