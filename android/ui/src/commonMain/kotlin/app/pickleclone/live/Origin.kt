package app.pickleclone.live

/** 주소의 출처(`scheme://host:port`). http(s) 주소가 아니면 null. */
internal expect fun originOf(url: String): String?
