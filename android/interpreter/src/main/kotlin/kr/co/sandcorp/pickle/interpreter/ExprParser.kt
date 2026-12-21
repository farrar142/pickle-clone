package kr.co.sandcorp.pickle.interpreter

sealed interface Expr {
    data class Lit(val value: Value) : Expr
    data class Ident(val name: String) : Expr
    data class Member(val obj: Expr, val name: String) : Expr
    data class Index(val obj: Expr, val index: Expr) : Expr
    data class Call(val name: String, val args: List<Expr>) : Expr
    data class Not(val operand: Expr) : Expr
    data class Binary(val op: String, val left: Expr, val right: Expr) : Expr
    data class Ternary(val cond: Expr, val then: Expr, val otherwise: Expr) : Expr
}

/** 쓸 수 있는 함수와 인자 수. 목록에 없는 함수는 문법 오류다. */
internal val FUNCTION_ARITY = mapOf("count" to 1, "last" to 1, "fmtElapsed" to 2, "fmtAgo" to 2, "fmtBytes" to 1)

private sealed interface Tok {
    data class Num(val v: Double) : Tok
    data class Str(val v: String) : Tok
    data class Id(val v: String) : Tok
    data class P(val v: String) : Tok
}

private val PUNCT2 = listOf("&&", "||", "==", "!=", "<=", ">=")
private const val PUNCT1 = "()[].,?:!<>+"

private fun lex(src: String): List<Tok> {
    val out = ArrayList<Tok>()
    var i = 0
    while (i < src.length) {
        val c = src[i]
        when {
            c == ' ' || c == '\t' || c == '\n' || c == '\r' -> i++
            c == '\'' -> {
                val sb = StringBuilder()
                i++
                while (true) {
                    if (i >= src.length) throw ExprSyntaxError("작은따옴표 문자열이 닫히지 않았다")
                    val d = src[i]
                    if (d == '\\') {
                        val e = src.getOrNull(i + 1)
                        if (e != '\'' && e != '\\') throw ExprSyntaxError("알 수 없는 이스케이프")
                        sb.append(e)
                        i += 2
                    } else if (d == '\'') {
                        i++
                        break
                    } else {
                        sb.append(d)
                        i++
                    }
                }
                out.add(Tok.Str(sb.toString()))
            }
            c in '0'..'9' -> {
                var j = i
                while (j < src.length && src[j] in '0'..'9') j++
                if (src.getOrNull(j) == '.' && src.getOrNull(j + 1)?.let { it in '0'..'9' } == true) {
                    j++
                    while (j < src.length && src[j] in '0'..'9') j++
                }
                out.add(Tok.Num(src.substring(i, j).toDouble()))
                i = j
            }
            c in 'A'..'Z' || c in 'a'..'z' || c == '_' -> {
                var j = i + 1
                while (j < src.length && (src[j] in 'A'..'Z' || src[j] in 'a'..'z' || src[j] in '0'..'9' || src[j] == '_')) j++
                out.add(Tok.Id(src.substring(i, j)))
                i = j
            }
            src.length >= i + 2 && src.substring(i, i + 2) in PUNCT2 -> {
                out.add(Tok.P(src.substring(i, i + 2)))
                i += 2
            }
            c in PUNCT1 -> {
                out.add(Tok.P(c.toString()))
                i++
            }
            else -> throw ExprSyntaxError("알 수 없는 글자: $c")
        }
    }
    return out
}

private class Parser(private val toks: List<Tok>) {
    private var pos = 0

    private fun peekP(v: String) = (toks.getOrNull(pos) as? Tok.P)?.v == v

    private fun eatP(v: String): Boolean {
        if (!peekP(v)) return false
        pos++
        return true
    }

    private fun expectP(v: String) {
        if (!eatP(v)) throw ExprSyntaxError("'$v' 가 필요하다")
    }

    fun parseAll(): Expr {
        val e = expr()
        if (pos < toks.size) throw ExprSyntaxError("식 뒤에 남는 것이 있다")
        return e
    }

    private fun expr(): Expr {
        val cond = binary(0)
        if (eatP("?")) {
            val a = expr()
            expectP(":")
            val b = expr()
            return Expr.Ternary(cond, a, b)
        }
        return cond
    }

    // 위가 낮은 우선순위: || · && · ==,!= · 비교 · +
    private val levels = listOf(
        listOf("||"),
        listOf("&&"),
        listOf("==", "!="),
        listOf("<", "<=", ">", ">="),
        listOf("+"),
    )

    private fun binary(level: Int): Expr {
        if (level == levels.size) return unary()
        var left = binary(level + 1)
        while (true) {
            val t = toks.getOrNull(pos)
            if (t is Tok.P && t.v in levels[level]) {
                pos++
                left = Expr.Binary(t.v, left, binary(level + 1))
            } else return left
        }
    }

    private fun unary(): Expr = if (eatP("!")) Expr.Not(unary()) else primary()

    private fun primary(): Expr {
        val t = toks.getOrNull(pos) ?: throw ExprSyntaxError("식이 끝났다")
        when (t) {
            is Tok.Num -> { pos++; return Expr.Lit(Value.Num(t.v)) }
            is Tok.Str -> { pos++; return Expr.Lit(Value.Str(t.v)) }
            is Tok.P -> {
                if (t.v == "(") {
                    pos++
                    val e = expr()
                    expectP(")")
                    return e
                }
                throw ExprSyntaxError("뜻밖의 '${t.v}'")
            }
            is Tok.Id -> {
                pos++
                when (t.v) {
                    "true" -> return Expr.Lit(Value.Bool(true))
                    "false" -> return Expr.Lit(Value.Bool(false))
                    "null" -> return Expr.Lit(Value.Null)
                }
                if (peekP("(")) {
                    pos++
                    val args = ArrayList<Expr>()
                    if (!peekP(")")) {
                        do args.add(expr()) while (eatP(","))
                    }
                    expectP(")")
                    val arity = FUNCTION_ARITY[t.v] ?: throw ExprSyntaxError("모르는 함수: ${t.v}")
                    if (args.size != arity) throw ExprSyntaxError("${t.v} 는 인자가 ${arity}개다")
                    return Expr.Call(t.v, args)
                }
                var e: Expr = Expr.Ident(t.v)
                while (true) {
                    if (eatP(".")) {
                        val n = toks.getOrNull(pos) as? Tok.Id ?: throw ExprSyntaxError("'.' 뒤에는 이름이 온다")
                        pos++
                        e = Expr.Member(e, n.v)
                    } else if (eatP("[")) {
                        val index = expr()
                        expectP("]")
                        e = Expr.Index(e, index)
                    } else return e
                }
            }
        }
    }
}

/** 식 하나를 파싱한다. 문법이 틀리면 [ExprSyntaxError]. */
fun parseExpression(src: String): Expr = Parser(lex(src)).parseAll()
