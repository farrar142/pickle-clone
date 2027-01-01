package app.pickleclone

/** 서버가 정한 최소 판보다 낮아 업데이트해야 한다. [url] 이 없으면 업데이트 단추가 없다. */
data class UpdateRequired(val url: String?)

/** 점으로 나눈 숫자를 차례로 견준다. `-staging` 같은 꼬리는 보지 않고, 읽지 못하는 값은 낮다고 하지 않는다. */
fun versionBelow(current: String, minimum: String): Boolean {
    fun parts(value: String): List<Long>? = value.substringBefore('-').split('.').map { it.toLongOrNull() ?: return null }
    val have = parts(current) ?: return false
    val need = parts(minimum) ?: return false
    for (i in 0 until maxOf(have.size, need.size)) {
        val a = have.getOrElse(i) { 0 }
        val b = need.getOrElse(i) { 0 }
        if (a != b) return a < b
    }
    return false
}
