package app.pickleclone.vault

import java.net.IDN

/** 넣은 주소나 호스트를 저장하는 사이트로(명세 §5: punycode, 앞의 `www.` 제거). 사이트가 아니면 null. */
fun siteOf(input: String): String? {
    val host = input.trim().substringAfter("://").substringBefore('/').substringBefore('?').substringBefore('#').substringBefore(':')
    val ascii = try {
        IDN.toASCII(host)
    } catch (_: IllegalArgumentException) {
        return null
    }
    return storedSite(ascii).takeIf(VaultValues::isHost)
}
