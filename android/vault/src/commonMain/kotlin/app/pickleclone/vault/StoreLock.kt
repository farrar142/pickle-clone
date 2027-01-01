package app.pickleclone.vault

/** 다시 들어올 수 있는 잠금. */
internal expect class StoreLock() {
    fun <T> run(block: () -> T): T
}
