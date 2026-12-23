package kr.co.sandcorp.pickle.interpreter

/** 그릴 모양으로 푼 노드. 숨길 노드는 만들지 않는다. */
data class ResolvedNode(
    val type: String,
    val props: Map<String, Value>,
    val children: List<ResolvedNode>?,
) {
    /** fixtures 의 `expect` 와 견주는 꼴. */
    fun toValue(): Value {
        val m = LinkedHashMap<String, Value>(props)
        m["type"] = Value.Str(type)
        children?.let { m["children"] = Value.Arr(it.map(ResolvedNode::toValue)) }
        return Value.Obj(m)
    }
}

private fun resolveValue(v: kotlinx.serialization.json.JsonElement, scope: Scope): Value =
    if (v is kotlinx.serialization.json.JsonPrimitive && v.isString) evalTemplate(parseTemplate(v.content), scope) else resolveInner(v, scope)

private fun resolveInner(v: kotlinx.serialization.json.JsonElement, scope: Scope): Value = when (v) {
    is kotlinx.serialization.json.JsonArray -> Value.Arr(v.map { resolveValue(it, scope) })
    is kotlinx.serialization.json.JsonObject ->
        Value.Obj(v.entries.associate { (k, x) -> k to if (k == "action") x.toValue() else resolveValue(x, scope) })
    else -> v.toValue()
}

/**
 * 노드 하나를 그릴 모양으로 푼다(서버 TS 해석기와 같은 결과).
 * 숨김(null): visible 거짓, 식 오류, 모르는 type(fallback 없음). 식 오류는 그 노드와 아래를 통째로 숨긴다.
 */
fun resolveNode(node: BundleNode, scope: Scope, types: Set<String> = KNOWN_TYPES): ResolvedNode? {
    if (node.type !in types) return node.fallback?.let { resolveNode(it, scope, types) }
    try {
        node.exprField("visible")?.let { if (!isTruthy(evaluate(parseExpression(it), scope))) return null }
        val props = LinkedHashMap<String, Value>()
        for ((k, v) in node.raw) if (k !in STRUCTURAL_KEYS) props[k] = resolveValue(v, scope)
        var kids: List<ResolvedNode>? = null
        val children = node.children
        if (children != null || node.raw.containsKey("children")) {
            val out = ArrayList<ResolvedNode>()
            fun push(s: Scope) {
                for (c in children.orEmpty()) resolveNode(c, s, types)?.let(out::add)
            }
            val each = node.exprField("forEach")
            if (each != null) {
                when (val list = evaluate(parseExpression(each), scope)) {
                    is Value.Null -> {}
                    is Value.Arr -> list.items.forEachIndexed { index, item ->
                        val s = HashMap(scope)
                        s["item"] = item
                        s["index"] = Value.Num(index.toDouble())
                        node.alias?.let { s[it] = item }
                        push(s)
                    }
                    else -> throw ExprTypeError("forEach 는 배열이어야 한다")
                }
            } else {
                push(scope)
            }
            kids = out
        }
        return ResolvedNode(node.type, props, kids)
    } catch (_: ExprSyntaxError) {
        return null
    } catch (_: ExprTypeError) {
        return null
    }
}

/** 번들 하나를 상태·현재 시각으로 푼다. 모르는 schema 번호는 null(건너뜀). */
fun resolveBundle(bundle: Bundle, state: Value, now: String, types: Set<String> = KNOWN_TYPES): ResolvedNode? {
    if (bundle.schema != 1) return null
    val root = bundle.root ?: return null
    return resolveNode(root, mapOf("state" to state, "now" to Value.Str(now)), types)
}
