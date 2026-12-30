package app.pickleclone.ui

import app.pickleclone.vault.storedSite

/** [rgb] 는 글자 원의 바탕색. */
class LoginService(val name: String, val rgb: Long)

/** `schema/fixtures/login-services.json` 과 같은 목록(시험이 본다). */
val LOGIN_SERVICES: Map<String, LoginService> = linkedMapOf(
    "accounts.google.com" to LoginService("Google", 0x1A5FC4),
    "appleid.apple.com" to LoginService("Apple", 0x333333),
    "idmsa.apple.com" to LoginService("Apple", 0x333333),
    "login.microsoftonline.com" to LoginService("Microsoft", 0x0B5CAD),
    "login.live.com" to LoginService("Microsoft", 0x0B5CAD),
    "nid.naver.com" to LoginService("NAVER", 0x00702E),
    "accounts.kakao.com" to LoginService("Kakao", 0x6B4E00),
    "access.line.me" to LoginService("LINE", 0x046A38),
    "login.yahoo.com" to LoginService("Yahoo", 0x5F01D1),
    "login.yahoo.co.jp" to LoginService("Yahoo! JAPAN", 0xB00020),
    "id.atlassian.com" to LoginService("Atlassian", 0x0747A6),
    "signin.aws.amazon.com" to LoginService("AWS", 0x8A4B00),
    "accounts.spotify.com" to LoginService("Spotify", 0x0F6E33),
    "login.coupang.com" to LoginService("Coupang", 0x9B1C1C),
    "auth.openai.com" to LoginService("OpenAI", 0x0D5C4A),
    "accounts.nintendo.com" to LoginService("Nintendo", 0xB3000F),
    "login.salesforce.com" to LoginService("Salesforce", 0x005A8C),
)

/**
 * 저장 사이트 규칙으로 다듬은 호스트가 목록과 완전히 같을 때만. 입력칸이 있는 프레임의 호스트 [host] 가
 * 맨 위 문서의 [topHost] 와 다르면 이름을 쓰지 않는다.
 */
fun loginService(host: String, topHost: String?): LoginService? =
    if (topHost != null && topHost != host) null else LOGIN_SERVICES[storedSite(host)]
