"""합성 앞에서 숫자를 한글로 푼다."""

import re

_SINO = ["", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"]
_SMALL = ["", "십", "백", "천"]
_BIG = ["", "만", "억", "조"]
_NATIVE_ONES = ["", "한", "두", "세", "네", "다섯", "여섯", "일곱", "여덟", "아홉"]
_NATIVE_TENS = ["", "열", "스물", "서른", "마흔", "쉰", "예순", "일흔", "여든", "아흔"]


def digits(s: str, zero: str = "공") -> str:
    return "".join(zero if c == "0" else _SINO[int(c)] for c in s)


def sino(n: int) -> str:
    if n == 0:
        return "영"
    groups = []
    for big in _BIG:
        n, group = divmod(n, 10_000)
        if group:
            word = ""
            for place in (3, 2, 1, 0):
                d = group // 10**place % 10
                if d:
                    word += ("" if d == 1 and place else _SINO[d]) + _SMALL[place]
            if big == "만" and group == 1:
                word = ""
            groups.append(word + big)
    return " ".join(reversed(groups))


def native(n: int) -> str:
    """1~99 의 관형사 꼴(한, 두, 스무). 그 밖은 한자어."""
    if not 0 < n < 100:
        return sino(n)
    if n == 20:
        return "스무"
    return _NATIVE_TENS[n // 10] + _NATIVE_ONES[n % 10]


_PATTERN = re.compile(
    r"(?<!\d)(?P<date>(?P<y>\d{4})-(?P<m>\d{1,2})-(?P<d>\d{1,2}))(?!\d)"
    r"|(?<!\d)(?P<phone>\d{2,4}(?:-\d{3,4}){1,3}|0\d{1,2}[ .]\d{3,4}[ .]\d{4})(?!\d)"
    r"|(?<![\d:])(?P<time>(?P<h>[01]?\d|2[0-4]):(?P<min>[0-5]\d))(?![\d:])"
    r"|(?<![\d.])(?P<int>\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.(?P<frac>\d+))?"
    r"(?P<unit> ?(?:%|시간|시|개월|개(?![국년])|명|살|마리|잔|병|장|권|곳|군데|가지|사람|번째|번(?!호| ?출구)|달(?!러)|월))?"
)
_NATIVE_UNITS = {"시간", "시", "개", "명", "살", "마리", "잔", "병", "장", "권", "곳", "군데", "가지", "사람", "번", "번째", "달"}


def _replace(match: re.Match) -> str:
    if match["date"]:
        return f"{sino(int(match['y']))}년 {_month(int(match['m']))} {sino(int(match['d']))}일"
    if match["phone"]:
        return ", ".join(digits(group) for group in re.split(r"[-. ]", match["phone"]))
    if match["time"]:
        hour, minute = int(match["h"]), int(match["min"])
        word = f"{native(hour)} 시"
        return f"{word} {sino(minute)} 분" if minute else word

    raw, frac, unit = match["int"], match["frac"], (match["unit"] or "").strip()
    number = raw.replace(",", "")
    # 0 으로 시작하거나 셈으로 읽기에 너무 긴 숫자는 번호다.
    if (len(number) > 1 and number[0] == "0") or len(number) > 12:
        word = digits(number)
    elif frac:
        word = f"{sino(int(number))} 점 {digits(frac, zero='영')}"
    else:
        n = int(number)
        if unit == "월" and 1 <= n <= 12:
            return _month(n)
        if unit == "번째" and n == 1:
            return "첫 번째"
        if unit in _NATIVE_UNITS and 0 < n < 100:
            return f"{native(n)} {unit}"
        word = sino(n)
    if unit == "%":
        return f"{word} 퍼센트"
    return word + (match["unit"] or "")


def _month(n: int) -> str:
    return {6: "유월", 10: "시월"}.get(n, f"{sino(n)}월")


def spell_numbers(text: str) -> str:
    return _PATTERN.sub(_replace, text)
