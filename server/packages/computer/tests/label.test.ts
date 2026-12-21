import { describe, expect, it } from 'vitest';
import { naverSearchQuery, stepLabel } from '../src/label.js';

const naver = (q: string) => `https://search.naver.com/search.naver?query=${encodeURIComponent(q)}`;

describe('stepLabel', () => {
  it('Naver 검색 주소를 열면 검색 문구', () => {
    expect(stepLabel('browser_open', { url: naver('성수동 데이트 코스') })).toBe('“성수동 데이트 코스” 검색을 했어요');
    expect(stepLabel('browser_open', { url: 'https://search.naver.com/search.naver?where=nexearch&query=a+b' })).toBe('“a b” 검색을 했어요');
  });

  it('그 밖의 주소는 「{사이트} 페이지를 읽었어요」', () => {
    expect(stepLabel('browser_open', { url: 'https://popga.co.kr/event/1' })).toBe('popga.co.kr 페이지를 읽었어요');
    expect(stepLabel('browser_open', { url: 'https://www.example.com/' })).toBe('example.com 페이지를 읽었어요');
  });

  it('검색어가 없는 Naver 주소는 그냥 사이트', () => {
    expect(stepLabel('browser_open', { url: 'https://search.naver.com/search.naver' })).toBe('search.naver.com 페이지를 읽었어요');
    expect(naverSearchQuery('https://search.naver.com/other?query=x')).toBeNull();
    expect(naverSearchQuery('https://evil.example/search.naver?query=x')).toBeNull();
    expect(naverSearchQuery('https://notsearch.naver.com.evil.io/search.naver?query=x')).toBeNull();
  });

  it('browser_read 는 읽은 페이지의 사이트(검색 페이지면 검색 문구)', () => {
    expect(stepLabel('browser_read', {}, { pageUrl: 'https://popga.co.kr/a' })).toBe('popga.co.kr 페이지를 읽었어요');
    expect(stepLabel('browser_read', {}, { pageUrl: naver('맛집') })).toBe('“맛집” 검색을 했어요');
    expect(stepLabel('browser_read', {})).toBe('Read the page');
  });

  it('file_write 는 파일명', () => {
    expect(stepLabel('file_write', { path: '서울/report.md' })).toBe('report.md 파일을 썼어요');
    expect(stepLabel('file_write', { path: '서울/report.md' }, { failed: true })).toBe('report.md 파일을 쓰지 못했어요');
    expect(stepLabel('file_write', {}, { failed: true })).toBe('파일을 쓰지 못했어요');
  });

  it('그 밖의 도구 단계는 영어 문장', () => {
    expect(stepLabel('browser_click', { ref: 'e3' })).toBe('Clicked an element on the page');
    expect(stepLabel('browser_type', { ref: 'e3', text: 'x' })).toBe('Typed text into a field');
    expect(stepLabel('browser_type', { ref: 'e3', text: 'x', submit: true })).toBe('Typed text and submitted it');
    expect(stepLabel('browser_screenshot', {})).toBe('Took a screenshot of the page');
  });

  it('입력이 이상해도 던지지 않는다', () => {
    expect(stepLabel('browser_open', null)).toBe('Opened a web page');
    expect(stepLabel('browser_open', { url: 'not a url' })).toBe('Opened a web page');
    expect(stepLabel('file_write', { path: 5 })).toBe('Wrote a file');
  });

  it('실패한 단계와 브라우저 오류 페이지는 읽었다고 말하지 않는다', () => {
    expect(stepLabel('browser_open', { url: 'https://nope.example.com/' }, { failed: true })).toBe('nope.example.com 페이지를 열지 못했어요');
    expect(stepLabel('browser_read', {}, { pageUrl: 'chrome-error://chromewebdata/' })).toBe('Read the page');
    expect(stepLabel('browser_read', {}, { pageUrl: 'chrome-error://chromewebdata/', failed: true })).toBe('페이지를 읽지 못했어요');
  });
});
