package app.pickleclone.vault

import kotlin.reflect.KClass

/* 옮긴 시험의 본문을 고치지 않으려고 JUnit 의 인자 순서(메시지 먼저)를 그대로 받는다. */

fun assertEquals(expected: Any?, actual: Any?) = kotlin.test.assertEquals(expected, actual)

fun assertEquals(message: String?, expected: Any?, actual: Any?) = kotlin.test.assertEquals(expected, actual, message)

fun assertArrayEquals(expected: ByteArray, actual: ByteArray) = kotlin.test.assertContentEquals(expected, actual)

fun assertTrue(value: Boolean) = kotlin.test.assertTrue(value)

fun assertTrue(message: String?, value: Boolean) = kotlin.test.assertTrue(value, message)

fun assertFalse(value: Boolean) = kotlin.test.assertFalse(value)

fun assertFalse(message: String?, value: Boolean) = kotlin.test.assertFalse(value, message)

fun assertNull(value: Any?) = kotlin.test.assertNull(value)

fun assertNull(message: String?, value: Any?) = kotlin.test.assertNull(value, message)

fun <T : Throwable> assertThrows(type: KClass<T>, block: () -> Unit): T = assertThrows(null, type, block)

fun <T : Throwable> assertThrows(message: String?, type: KClass<T>, block: () -> Unit): T {
    val thrown = runCatching(block).exceptionOrNull()
    kotlin.test.assertTrue(thrown != null && type.isInstance(thrown), "${message.orEmpty()} 던진 것: $thrown")
    @Suppress("UNCHECKED_CAST")
    return thrown as T
}

fun assertNotNull(value: Any?) {
    kotlin.test.assertNotNull(value)
}
