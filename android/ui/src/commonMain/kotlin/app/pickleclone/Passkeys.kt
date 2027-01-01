package app.pickleclone

/** 휴대폰의 패스키 창. 서버의 JSON 을 넘기고 휴대폰의 답 JSON 을 받는다. 취소했거나 못 만들면 null. */
interface Passkeys {
    suspend fun create(optionsJson: String): String?

    suspend fun get(optionsJson: String): String?
}
