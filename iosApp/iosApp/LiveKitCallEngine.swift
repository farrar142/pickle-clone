import AVFAudio
import LiveKit
import PickleShared

/// LiveKit 방 하나. 오디오 세션 설정은 SDK 에 맡기고, 판정은 Kotlin 의 `EngineCallTransport` 가 한다.
final class LiveKitCallEngine: NSObject, CallEngine, RoomDelegate, @unchecked Sendable {
    private let room = Room()
    private var listener: CallEngineListener?
    private var interruption: NSObjectProtocol?
    private var joining: Task<Void, Never>?
    private var microphone: Task<Void, Never>?
    private var session: SessionRequirementHandle?
    private var routeChange: NSObjectProtocol?
    private var speaker = false

    var hasParticipant: Bool { !room.remoteParticipants.isEmpty }

    func connect(url: String, token: String, listener: CallEngineListener, done: CallEngineResult) {
        self.listener = listener
        // 시스템 통화가 아니면(걸려 온 연습 전화, 올리지 못한 통화) 오디오 세션은 SDK 가 켠다.
        if !PickleSystemCall.holdsAudio { PickleSystemCall.releaseAudio() }
        room.add(delegate: self)
        interruption = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
        ) { notification in
            let type = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            if type == AVAudioSession.InterruptionType.began.rawValue { listener.interrupted() }
        }
        // 마이크를 켜기 전에도 녹음 겸 재생 세션이어야 귀 쪽 스피커를 고를 수 있다.
        session = try? AudioManager.shared.acquireSessionRequirement(.playbackAndRecording)
        routeChange = NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
        ) { [weak self] _ in self?.keepSpeaker() }
        applySpeaker()
        joining = run(done) { [room] in try await room.connect(url: url, token: token) }
    }

    func setMicrophone(on: Bool, done: CallEngineResult) {
        let previous = microphone
        microphone = run(done) { [room] in
            await previous?.value
            _ = try await room.localParticipant.setMicrophone(enabled: on)
        }
    }

    func setSpeaker(on: Bool) {
        speaker = on
        AudioManager.shared.isSpeakerOutputPreferred = on
        applySpeaker()
    }

    /// SDK 의 선호값은 헤드셋 경로를 바꾸지 않아 출력을 직접 고른다. 녹음 겸 재생이 아니면 실패하고 넘어간다.
    private func applySpeaker() {
        try? AVAudioSession.sharedInstance().overrideOutputAudioPort(speaker ? .speaker : .none)
    }

    /// 경로나 category 가 바뀌면 고른 출력이 풀린다.
    private func keepSpeaker() {
        let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
        if speaker, !outputs.contains(where: { $0.portType == .builtInSpeaker }) { applySpeaker() }
    }

    func close() {
        if let interruption { NotificationCenter.default.removeObserver(interruption) }
        interruption = nil
        if let routeChange { NotificationCenter.default.removeObserver(routeChange) }
        routeChange = nil
        listener = nil
        room.remove(delegate: self)
        let pending = joining
        pending?.cancel()
        // 들어가는 중이거나 마이크를 켜는 중이면 끝난 뒤에 나간다. 세션은 나간 뒤에 놓는다.
        Task { [room, microphone, session] in
            await pending?.value
            await microphone?.value
            await room.disconnect()
            try? session?.release()
        }
        session = nil
    }

    private func run(_ done: CallEngineResult, _ work: @escaping @Sendable () async throws -> Void) -> Task<Void, Never> {
        Task { @MainActor in
            do {
                try await work()
                done.succeeded()
            } catch {
                done.failed(message: error.localizedDescription)
            }
        }
    }

    // SDK 는 자기 큐에서 부른다. `listener` 는 메인에서만 읽고 쓴다.
    private func notify(_ event: @escaping @Sendable (CallEngineListener) -> Void) {
        DispatchQueue.main.async {
            if let listener = self.listener { event(listener) }
        }
    }

    func room(_: Room, participantDidConnect _: RemoteParticipant) {
        notify { $0.participantJoined() }
    }

    func room(_: Room, didStartReconnectWithMode _: ReconnectMode) {
        notify { $0.reconnecting() }
    }

    func room(_: Room, didCompleteReconnectWithMode _: ReconnectMode) {
        notify { $0.reconnected() }
    }

    func room(_: Room, didDisconnectWithError _: LiveKitError?) {
        notify { $0.disconnected() }
    }
}
