/** 그림 만들기 제공자(명세 18 §4). */
export interface ImageGenerator {
  /** 시험용 제공자. 서버가 결과에 「시험용」 표시를 붙인다. */
  stub?: boolean;
  generate(o: { prompt: string }): Promise<{ bytes: Uint8Array; mime: string }>;
  /** 받은 그림을 말대로 고친 새 그림을 낸다(명세 21 §16.6). */
  edit(o: { prompt: string; image: { bytes: Uint8Array; mime: string } }): Promise<{ bytes: Uint8Array; mime: string }>;
}

/** 동영상·음성 읽기 제공자(명세 18 §4). */
export interface MediaReader {
  stub?: boolean;
  read(o: { stream: AsyncIterable<Uint8Array>; mime: string }): Promise<{ text: string }>;
}
