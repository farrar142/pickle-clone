package kr.co.sandcorp.pickle.protocol

import kotlinx.coroutines.flow.SharedFlow

/** 여섯째 조각의 화면·카드가 서버를 부르는 데 쓰는 것. 호출은 화면마다 [PickleApi] 확장 함수 파일로 더한다. */
class ProactiveServer(val api: PickleApi, val sessions: SessionManager, val events: SharedFlow<ServerEvent.Proactive>, val connect: ConnectFlow = ConnectFlow(api, sessions))
