/** 부탁이 하나뿐인 말인지. 아니면 모델을 다시 불러 남은 부탁을 잇는다. */
export const onlyOneRequest = (text: string): boolean =>
  text.split(/[.?!~\n]+/).filter((s) => s.trim()).length <= 1 && !/그리고|,|면서|아니면|(?<![말라다자냐])고\s+(?!있)|(?:알려|켜|꺼|만들어|지워|찾아)\s*주고|줘\s+\S/.test(text.trim());
