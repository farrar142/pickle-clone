package app.pickleclone.interpreter

import kotlin.math.floor

typealias Scope = Map<String, Value>

fun isTruthy(v: Value): Boolean = when (v) {
    is Value.Null -> false
    is Value.Bool -> v.v
    is Value.Str -> v.v != ""
    is Value.Num -> v.v != 0.0
    else -> true
}

/** 문자열 이음에 쓰는 글자 꼴: null 은 빈 문자열, 숫자·불리언은 그대로, 배열·객체는 타입 오류. */
fun stringify(v: Value): String = when (v) {
    is Value.Null -> ""
    is Value.Str -> v.v
    is Value.Num -> numToString(v.v)
    is Value.Bool -> v.v.toString()
    else -> throw ExprTypeError("배열·객체는 글자로 바꿀 수 없다")
}

private fun member(obj: Value, key: String): Value = (obj as? Value.Obj)?.fields?.get(key) ?: Value.Null

private fun indexOf(obj: Value, idx: Value): Value = when {
    obj is Value.Arr -> {
        val d = (idx as? Value.Num)?.v
        if (d != null && d == floor(d) && d >= 0 && d < obj.items.size) obj.items[d.toInt()] else Value.Null
    }
    obj is Value.Obj && idx is Value.Str -> member(obj, idx.v)
    else -> Value.Null
}

private fun equalsValue(a: Value, b: Value): Boolean = when {
    a is Value.Null || b is Value.Null -> a == b
    a is Value.Arr || a is Value.Obj || b is Value.Arr || b is Value.Obj -> false // 배열·객체끼리는 같지 않다
    else -> a == b // 타입이 다르면 data class 가 같지 않다
}

private fun compare(op: String, a: Value, b: Value): Boolean {
    val c = when {
        a is Value.Num && b is Value.Num -> a.v.compareTo(b.v)
        a is Value.Str && b is Value.Str -> a.v.compareTo(b.v)
        else -> return false
    }
    return when (op) {
        "<" -> c < 0
        "<=" -> c <= 0
        ">" -> c > 0
        else -> c >= 0
    }
}

fun evaluate(e: Expr, scope: Scope): Value = when (e) {
    is Expr.Lit -> e.value
    is Expr.Ident -> scope[e.name] ?: Value.Null
    is Expr.Member -> member(evaluate(e.obj, scope), e.name)
    is Expr.Index -> indexOf(evaluate(e.obj, scope), evaluate(e.index, scope))
    is Expr.Call -> callFunction(e.name, e.args.map { evaluate(it, scope) })
    is Expr.Not -> Value.Bool(!isTruthy(evaluate(e.operand, scope)))
    is Expr.Ternary ->
        if (isTruthy(evaluate(e.cond, scope))) evaluate(e.then, scope) else evaluate(e.otherwise, scope)
    is Expr.Binary -> when (e.op) {
        "||" -> Value.Bool(isTruthy(evaluate(e.left, scope)) || isTruthy(evaluate(e.right, scope)))
        "&&" -> Value.Bool(isTruthy(evaluate(e.left, scope)) && isTruthy(evaluate(e.right, scope)))
        else -> {
            val a = evaluate(e.left, scope)
            val b = evaluate(e.right, scope)
            when (e.op) {
                "==" -> Value.Bool(equalsValue(a, b))
                "!=" -> Value.Bool(!equalsValue(a, b))
                "+" -> if (a is Value.Num && b is Value.Num) Value.Num(a.v + b.v) else Value.Str(stringify(a) + stringify(b))
                else -> Value.Bool(compare(e.op, a, b))
            }
        }
    }
}
