package app.pickleclone.interpreter

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** `schema/fixtures/` 읽기. 파일 내용은 빌드 때 상수로 만든다(Kotlin/Native 테스트는 파일 경로를 받지 못한다). */
object Fixtures {
    private val files: Map<String, String> = mapOf(
        "bundles/briefing-card-2.bundle.json" to BUNDLES_BRIEFING_CARD_2_BUNDLE_JSON,
        "bundles/briefing-card.bundle.json" to BUNDLES_BRIEFING_CARD_BUNDLE_JSON,
        "bundles/calendar-add-card-2.bundle.json" to BUNDLES_CALENDAR_ADD_CARD_2_BUNDLE_JSON,
        "bundles/calendar-add-card-3.bundle.json" to BUNDLES_CALENDAR_ADD_CARD_3_BUNDLE_JSON,
        "bundles/calendar-add-card.bundle.json" to BUNDLES_CALENDAR_ADD_CARD_BUNDLE_JSON,
        "bundles/connect-card-2.bundle.json" to BUNDLES_CONNECT_CARD_2_BUNDLE_JSON,
        "bundles/connect-card.bundle.json" to BUNDLES_CONNECT_CARD_BUNDLE_JSON,
        "bundles/invalid.cases.json" to BUNDLES_INVALID_CASES_JSON,
        "bundles/mail-change-card.bundle.json" to BUNDLES_MAIL_CHANGE_CARD_BUNDLE_JSON,
        "bundles/mail-send-card.bundle.json" to BUNDLES_MAIL_SEND_CARD_BUNDLE_JSON,
        "bundles/offer-card.bundle.json" to BUNDLES_OFFER_CARD_BUNDLE_JSON,
        "bundles/peer-card-2.bundle.json" to BUNDLES_PEER_CARD_2_BUNDLE_JSON,
        "bundles/peer-card.bundle.json" to BUNDLES_PEER_CARD_BUNDLE_JSON,
        "bundles/peer-card.cases.json" to BUNDLES_PEER_CARD_CASES_JSON,
        "bundles/peer-result-2.bundle.json" to BUNDLES_PEER_RESULT_2_BUNDLE_JSON,
        "bundles/peer-result.bundle.json" to BUNDLES_PEER_RESULT_BUNDLE_JSON,
        "bundles/peer-result.cases.json" to BUNDLES_PEER_RESULT_CASES_JSON,
        "bundles/permission-card-2.bundle.json" to BUNDLES_PERMISSION_CARD_2_BUNDLE_JSON,
        "bundles/permission-card-2.cases.json" to BUNDLES_PERMISSION_CARD_2_CASES_JSON,
        "bundles/permission-card.bundle.json" to BUNDLES_PERMISSION_CARD_BUNDLE_JSON,
        "bundles/permission-card.cases.json" to BUNDLES_PERMISSION_CARD_CASES_JSON,
        "bundles/phone-call-card-2.bundle.json" to BUNDLES_PHONE_CALL_CARD_2_BUNDLE_JSON,
        "bundles/phone-call-card.bundle.json" to BUNDLES_PHONE_CALL_CARD_BUNDLE_JSON,
        "bundles/phone-question-card.bundle.json" to BUNDLES_PHONE_QUESTION_CARD_BUNDLE_JSON,
        "bundles/resolve.cases.json" to BUNDLES_RESOLVE_CASES_JSON,
        "bundles/suggestion-card.bundle.json" to BUNDLES_SUGGESTION_CARD_BUNDLE_JSON,
        "bundles/takeover-card.bundle.json" to BUNDLES_TAKEOVER_CARD_BUNDLE_JSON,
        "bundles/takeover-card.cases.json" to BUNDLES_TAKEOVER_CARD_CASES_JSON,
        "bundles/task-card-2.bundle.json" to BUNDLES_TASK_CARD_2_BUNDLE_JSON,
        "bundles/task-card-2.cases.json" to BUNDLES_TASK_CARD_2_CASES_JSON,
        "bundles/task-card-3.bundle.json" to BUNDLES_TASK_CARD_3_BUNDLE_JSON,
        "bundles/task-card-3.cases.json" to BUNDLES_TASK_CARD_3_CASES_JSON,
        "bundles/task-card-4.bundle.json" to BUNDLES_TASK_CARD_4_BUNDLE_JSON,
        "bundles/task-card-4.cases.json" to BUNDLES_TASK_CARD_4_CASES_JSON,
        "bundles/task-card-5.bundle.json" to BUNDLES_TASK_CARD_5_BUNDLE_JSON,
        "bundles/task-card-5.cases.json" to BUNDLES_TASK_CARD_5_CASES_JSON,
        "bundles/task-card.bundle.json" to BUNDLES_TASK_CARD_BUNDLE_JSON,
        "bundles/task-card.cases.json" to BUNDLES_TASK_CARD_CASES_JSON,
        "bundles/vault-card.bundle.json" to BUNDLES_VAULT_CARD_BUNDLE_JSON,
        "bundles/vault-card.cases.json" to BUNDLES_VAULT_CARD_CASES_JSON,
        "clock.json" to CLOCK_JSON,
        "expressions.json" to EXPRESSIONS_JSON,
        "templates.json" to TEMPLATES_JSON,
    )

    fun text(path: String): String = files[path] ?: error("fixture 없음: $path")

    fun json(path: String): JsonObject = Json.parseToJsonElement(text(path)).jsonObject
}

fun JsonObject.cases(key: String = "cases"): List<JsonObject> = getValue(key).jsonArray.map { it.jsonObject }

fun JsonObject.name(): String = getValue("name").jsonPrimitive.content

fun JsonElement?.scope(): Scope = (this as? JsonObject)?.entries?.associate { (k, v) -> k to v.toValue() } ?: emptyMap()

/** 식 시험 `expect`: `{"error": 종류}` 면 그 종류. */
fun JsonElement.errorKind(): String? = (this as? JsonObject)?.get("error")?.jsonPrimitive?.content

fun JsonArray.names(): List<String> = map { it.jsonObject.name() }
