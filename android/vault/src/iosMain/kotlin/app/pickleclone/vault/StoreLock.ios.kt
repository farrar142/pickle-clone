package app.pickleclone.vault

import platform.Foundation.NSRecursiveLock

internal actual class StoreLock {
    private val lock = NSRecursiveLock()

    actual fun <T> run(block: () -> T): T {
        lock.lock()
        try {
            return block()
        } finally {
            lock.unlock()
        }
    }
}
