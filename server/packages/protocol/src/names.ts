/** 정규식 문자 클래스(`[…]`) 안에 넣는 조각. `u` 플래그로 쓴다. */
const JAPANESE = '\\u3005\\u3040-\\u30FF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uFF66-\\uFF9F';

/** 상대가 정한 별명에 허용하는 글자. 앱의 `ContactDetail` 과 같은 글자 집합이다. */
export const ALIAS_CHARS = `가-힣A-Za-z0-9 ·(),&'${JAPANESE}-`;

/**
 * 파일·폴더 이름 한 토막에 허용하는 글자: 한글·영문·가나·한자·숫자·`-`·`_`·`.`.
 * 일본어 이름에 흔한 반각 가운뎃점(U+FF65), 호환 한자(﨑), 확장 한자(𠮷)도 받는다.
 */
export const FILE_NAME_CHARS = `가-힣ㄱ-ㅎㅏ-ㅣA-Za-z0-9_.${JAPANESE}\\uFF65\\uFA0E-\\uFA29\\u{20000}-\\u{3FFFF}-`;
