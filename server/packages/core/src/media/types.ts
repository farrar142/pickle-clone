/** 그림 만들기 제공자(명세 18 §4). */
export interface ImageGenerator {
  generate(o: { prompt: string }): Promise<{ bytes: Uint8Array; mime: string }>;
}

/** 동영상·음성 읽기 제공자(명세 18 §4). */
export interface MediaReader {
  read(o: { stream: AsyncIterable<Uint8Array>; mime: string }): Promise<{ text: string }>;
}
