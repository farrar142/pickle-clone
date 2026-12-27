package app.pickleclone.vault

/** 새 휴대폰으로 옮겨지는 키-값 저장소. 모든 호출은 막히므로 main 스레드에서 부르지 않는다. */
interface BlockStore {
    /** 그 자리에 값이 없거나 이 기기에서 저장소를 쓸 수 없으면 `null`. 읽기가 실패하면 던진다. */
    fun get(key: String): ByteArray?

    /** [cloud] 가 false 면 기기 간 복사에만 실리고, 전에 올린 클라우드 사본은 다음 동기화 때 지워진다. */
    fun put(key: String, bytes: ByteArray, cloud: Boolean)

    fun remove(key: String)

    fun isEndToEndEncrypted(): Boolean
}
