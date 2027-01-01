package app.pickleclone.push

import android.content.Intent

/** 알림 하나. [intent] 가 없으면 채팅으로 열고, [urgent] 면 머리 위에 뜬다. [id] 는 종류마다 다르다([PushNotifier] 는 1~3 을 쓴다). */
data class Notice(val tag: String, val id: Int, val channelId: String, val channelName: Int, val title: String, val intent: Intent? = null, val urgent: Boolean = false, val body: String? = null, val timeoutMs: Long? = null, val replies: Boolean = false)
