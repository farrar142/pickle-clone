/** 작업을 어느 엔진이 돌렸는가(`tasks.engine`). */
export const GRAPH_ENGINE = 'graph';

/** 지운 루프 엔진이 돌리던 작업(`loop`)과 빈 칸은 graph 가 이어받아 그렇게 적는다(명세 12 §11). 모르는 값은 그대로 둔다. */
export const engineFor = (engine: string | null): string => (!engine || engine === 'loop' ? GRAPH_ENGINE : engine);
