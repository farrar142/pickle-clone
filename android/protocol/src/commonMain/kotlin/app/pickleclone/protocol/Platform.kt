package app.pickleclone.protocol

/** 받은 주소에서 검사에 쓰는 부분. [path] 는 퍼센트 인코딩을 푼 값, [rawQuery] 는 그대로다. */
internal class LinkUri(val host: String?, val path: String?, val rawQuery: String?, val port: Int)

/** 주소가 아니면 null. 포트를 적지 않은 주소의 [LinkUri.port] 는 -1 이다. */
internal expect fun parseUri(url: String): LinkUri?

/** 쿼리의 이름·값 하나를 푼다(`+` 는 공백). */
internal expect fun decodeQueryPart(text: String): String
