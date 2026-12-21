package kr.co.sandcorp.pickle.interpreter

/** 문자열 속성을 글자와 `{{ 식 }}` 조각으로 나눈 것. */
class Template internal constructor(internal val parts: List<Any>)

/** 문자열 속성을 `{{ 식 }}` 조각으로 나눈다. 식 안의 작은따옴표 문자열은 `}}` 를 가려 준다. */
fun parseTemplate(src: String): Template {
    val parts = ArrayList<Any>()
    var i = 0
    val lit = StringBuilder()
    while (i < src.length) {
        if (src.startsWith("{{", i)) {
            var j = i + 2
            var inStr = false
            var closed = false
            while (j < src.length) {
                val c = src[j]
                if (inStr) {
                    if (c == '\\') j++ else if (c == '\'') inStr = false
                } else if (c == '\'') {
                    inStr = true
                } else if (src.startsWith("}}", j)) {
                    closed = true
                    break
                }
                j++
            }
            if (!closed) throw ExprSyntaxError("'{{' 가 '}}' 로 닫히지 않았다")
            if (lit.isNotEmpty()) parts.add(lit.toString())
            lit.clear()
            parts.add(parseExpression(src.substring(i + 2, j)))
            i = j + 2
        } else {
            lit.append(src[i])
            i++
        }
    }
    if (lit.isNotEmpty() || parts.isEmpty()) parts.add(lit.toString())
    return Template(parts)
}

/** 문자열 전체가 `{{ … }}` 하나면 원래 타입을 유지하고, 아니면 글자로 이어 붙인다. */
fun evalTemplate(t: Template, scope: Scope): Value {
    val only = t.parts.singleOrNull()
    if (only is Expr) return evaluate(only, scope)
    return Value.Str(t.parts.joinToString("") { if (it is String) it else stringify(evaluate(it as Expr, scope)) })
}

fun renderTemplate(src: String, scope: Scope): Value = evalTemplate(parseTemplate(src), scope)
