# 모델 브리지: 내 Claude 구독으로

`server/apps/claude-bridge` 는 공식 `claude -p` 를 **Anthropic Messages API 형식**의 엔드포인트(`POST /v1/messages`)로 감싼 작은 서버다. OpenAI 호환은 아니다. 워커는 API 키를 쓸 때와 같은 형식으로 요청하고, 브리지가 요청마다 `claude` 를 한 번 실행한다.

## 요청 하나

```mermaid
sequenceDiagram
  participant W as 워커
  participant B as 브리지
  participant C as claude -p
  participant M as Anthropic

  W->>B: POST /v1/messages (대화, 도구 목록, 내부 토큰)
  B->>C: 새 프로세스: 대화를 표준 입력으로, 도구 목록은 루프백 MCP 로
  C->>M: 내 구독으로 호출
  M-->>C: 「이 도구를 불러라」
  C-->>B: tool_use
  Note over B,C: 브리지는 여기서 claude 를 끝낸다
  B-->>W: tool_use (스트림)
  W->>W: 도구 실행 (허락이 필요하면 멈춤)
  W->>B: POST /v1/messages (대화 전체 + tool_result)
  B->>C: 새 프로세스
  C->>M: 내 구독으로 호출
  M-->>C: 답
  C-->>B: 글
  B-->>W: 글 (스트림)
```

- 도구는 `claude` 가 돌리지 않는다. 기본 도구·설정·슬래시 명령·`@파일` 첨부를 모두 끄고, 요청이 넘긴 도구만 보인다.
- 이어지는 세션이 없다. 요청마다 대화 전체를 다시 싣기 때문에 첫 글자가 API 직접 호출보다 늦다.
- 구조화 출력(`output_config.format` 의 JSON 스키마)은 `claude` 의 `--json-schema` 로 넘기고, 스키마에 맞는 답이 나온 뒤에 JSON 글 하나로 돌려준다(흘려보내지 않는다). 도구와 함께는 받지 않는다. 상대에게 보낼 말의 검사가 이 길을 쓴다.
- `tool_choice` 강제는 받지 않는다.
- 브리지가 실패하면 그 요청은 실패한다. 다른 모델로 넘어가지 않는다.

## 켜기

1. 내 컴퓨터에 [Claude Code](https://code.claude.com/docs/en/setup) 를 설치하고 `claude setup-token` 을 실행해 자기 계정으로 로그인한다. 1년짜리 토큰이 한 번 보인다([인증 문서](https://code.claude.com/docs/en/authentication)). Pro·Max 같은 구독이 있어야 한다.
2. 서버의 `pickle-clone` 폴더에 있는 `.env.claude-bridge` 에 적는다.

```
CLAUDE_CODE_OAUTH_TOKEN=<setup-token 이 보여 준 값>
```

3. `./start.sh` 를 실행한다. 가입한 계정이 아직 없었으면 가입한 뒤 한 번 더 실행한다.

구독 토큰은 브리지 컨테이너만 받는다. 브리지와 워커가 함께 쓰는 내부 토큰은 `start.sh` 가 만들고, 먼저 가입한 계정(`MODEL_BRIDGE_USER_IDS`)의 요청만 브리지로 간다.

## 쓰기 전에

- **내 구독을 나만 쓰는 용도다.** 여럿이 나눠 쓰거나, 다른 사람에게 공개한 서버에서 쓰지 않는다.
- Anthropic 의 [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) 는 구독 로그인을 「Claude Code 와 Anthropic 앱의 평범한 사용」을 위한 것으로 적고, 제품·서비스를 만드는 개발자는 API 키를 쓰라고 하며, 다른 사람을 대신해 구독 인증 정보로 요청을 보내는 것을 허용하지 않는다. 자기 서버에서 이렇게 쓰는 것이 허용되는지는 **이 저장소가 확인하지 못했다.** 직접 읽고 판단한다. 애매하면 API 키를 쓴다. (2026-12-24 에 본 내용)
- 구독의 사용 한도를 Claude 앱·Claude Code 와 함께 쓴다([Pro·Max 에서 Claude Code 쓰기](https://support.claude.com/en/articles/11145838-use-claude-code-with-your-pro-or-max-plan)).
- 토큰이 밖에 알려졌으면 Claude 계정에서 바로 폐기하고 다시 만든다.

운영 배포에서 켜는 법은 [운영 문서](operations.md#모델-브리지임시).
