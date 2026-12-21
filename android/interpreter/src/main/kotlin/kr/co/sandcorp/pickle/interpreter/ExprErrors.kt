package kr.co.sandcorp.pickle.interpreter

/** 문법 오류. 앱은 해당 노드를 그리지 않는다. */
class ExprSyntaxError(message: String) : RuntimeException(message)

/** 값의 타입이 맞지 않는 오류(실행 중). 앱은 해당 노드를 그리지 않는다. */
class ExprTypeError(message: String) : RuntimeException(message)
