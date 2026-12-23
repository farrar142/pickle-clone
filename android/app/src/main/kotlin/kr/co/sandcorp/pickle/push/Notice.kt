package kr.co.sandcorp.pickle.push

/** 채팅으로 여는 알림 하나. [id] 는 종류마다 다르다([PushNotifier] 는 1~3 을 쓴다). */
data class Notice(val tag: String, val id: Int, val channelId: String, val channelName: Int, val title: String)
