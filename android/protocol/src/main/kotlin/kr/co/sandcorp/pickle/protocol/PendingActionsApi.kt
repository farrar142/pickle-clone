package kr.co.sandcorp.pickle.protocol

/** 확인 카드의 승인·닫기(명세 06 §11). `version` 이 다르면 409. */
suspend fun PickleApi.answerAction(accessToken: String, actionId: String, approve: Boolean, version: Int): ApiResult<Unit> =
    send(post("v1/actions/$actionId/${if (approve) "approve" else "dismiss"}", """{"version":$version}""", accessToken)) { }
