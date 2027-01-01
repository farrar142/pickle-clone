package app.pickleclone.vault

internal actual class StoreLock {
    actual fun <T> run(block: () -> T): T = synchronized(this) { block() }
}
