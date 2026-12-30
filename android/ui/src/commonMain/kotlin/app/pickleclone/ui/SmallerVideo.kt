package app.pickleclone.ui

/** 줄였더니 원본보다 커졌으면 [copy](원본을 다시 인코딩하지 않고 위치 정보 없이 옮겨 담은 것)를 쓴다. */
suspend fun <T : Any> smallerVideo(originalBytes: Long, shrunk: T, bytesOf: (T) -> Long, copy: suspend () -> T?): T {
    if (originalBytes <= 0 || bytesOf(shrunk) <= originalBytes) return shrunk
    val kept = copy() ?: return shrunk
    return if (bytesOf(kept) < bytesOf(shrunk)) kept else shrunk
}
