package kr.co.sandcorp.pickle

import android.app.Application
import android.os.Build
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import okhttp3.HttpUrl.Companion.toHttpUrl
import kr.co.sandcorp.pickle.protocol.ChatEngine
import kr.co.sandcorp.pickle.protocol.OkHttpChatTransport
import kr.co.sandcorp.pickle.protocol.PickleApi
import kr.co.sandcorp.pickle.protocol.SessionManager
import kr.co.sandcorp.pickle.storage.SharedPrefsOutboxStore
import kr.co.sandcorp.pickle.storage.SharedPrefsSessionStore

/** 화면이 돌아가도(회전 등) 로그인 진행 상태가 남도록 컨트롤러를 앱 수명에 둔다. */
class PickleApp : Application() {
    val controller: AppController by lazy {
        val store = SharedPrefsSessionStore(this)
        val api = PickleApi(ServerConfig.BASE_URL)
        val sessions = SessionManager(api, store)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        AppController(
            api = api,
            sessions = sessions,
            store = store,
            install = InstallInfo(store.deviceId(), Build.MODEL ?: "unknown", BuildConfig.VERSION_NAME),
            serverBaseUrl = ServerConfig.BASE_URL,
            scope = scope,
            pushToken = { kr.co.sandcorp.pickle.push.Fcm.token(this) },
            chat = ChatEngine(api, sessions, OkHttpChatTransport(ServerConfig.BASE_URL.toHttpUrl()), CoroutineScope(SupervisorJob() + Dispatchers.Default), outboxStore = SharedPrefsOutboxStore(this), cache = kr.co.sandcorp.pickle.protocol.StoreChatCache(store)),
        )
    }
}
