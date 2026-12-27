package app.pickleclone.storage

/** 문자열을 봉인했다 여는 상자. 열 수 없으면(키가 없어졌거나 값이 깨졌으면) null. */
interface SecretBox {
    fun seal(plain: String): String

    fun open(sealed: String): String?
}
