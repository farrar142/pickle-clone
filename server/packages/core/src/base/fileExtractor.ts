// PDF·문서·zip 을 여는 자리(명세 15 §3.6). worker 는 파일을 직접 열지 않고 이 뒤에서 부른다.

export interface ExtractFile {
  /** 보관함 id. zip 안 파일은 `<id>/<번호>`. 뽑은 결과를 저장해 두는 열쇠로 쓴다. */
  id: string;
  name: string;
  mime: string;
  bytes: Uint8Array;
}

export interface FileProbe {
  kind: 'pdf' | 'text' | 'zip' | 'other';
  pages?: number;
  encrypted: boolean;
}

export interface FileExtractor {
  probe(file: ExtractFile): Promise<FileProbe>;
  /** `next` 가 있으면 뒤가 더 있다. */
  text(file: ExtractFile, offset: number, limit: number): Promise<{ text: string; next?: number }>;
  list(zip: ExtractFile): Promise<Array<{ n: number; name: string }>>;
  entry(zip: ExtractFile, n: number): Promise<Uint8Array>;
  pages(pdf: ExtractFile, from: number, to: number): Promise<Uint8Array>;
  /** 모델이 받는 JPEG(긴 변 1600px 까지). */
  image(file: ExtractFile): Promise<Uint8Array>;
}
