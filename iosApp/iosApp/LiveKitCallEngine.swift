import AVFAudio
import LiveKit
import PickleShared

/// LiveKit 방 하나. 오디오 세션은 SDK 가 켜고 끄며, 판정은 Kotlin 의 `EngineCallTransport` 가 한다.
final class LiveKitCallEngine: NSObject, CallEngine, RoomDelegate, @unchecked Sendable {
    private let room = Room()
    private var listener: CallEngineListener?
    private var interruption: NSObjectProtocol?
    private var joining: Task<Void, Never>?

    var hasParticipant: Bool { !room.remoteParticipants.isEmpty }

    func connect(url: String, token: String, listener: CallEngineListener, done: CallEngineResult) {
        self.listener = listener
        room.add(delegate: self)
        interruption = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
        ) { notification in
            let type = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            if type == AVAudioSession.InterruptionType.began.rawValue { listener.interrupted() }
        }
        joining = run(done) { [room] in try await room.connect(url: url, token: token) }
    }

    func setMicrophone(on: Bool, done: CallEngineResult) {
        _ = run(done) { [room] in _ = try await room.localParticipant.setMicrophone(enabled: on) }
    }

    func setSpeaker(on: Bool) {
        AudioManager.shared.isSpeakerOutputPreferred = on
    }

    func close() {
        if let interruption { NotificationCenter.default.removeObserver(interruption) }
        interruption = nil
        listener = nil
        room.remove(delegate: self)
        // 스피커 선호는 SDK 의 기본값으로 돌린다.
        AudioManager.shared.isSpeakerOutputPreferred = true
        let pending = joining
        pending?.cancel()
        // 들어가는 중이면 끝난 뒤에 나간다.
        Task { [room] in
            await pending?.value
            await room.disconnect()
        }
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

    func room(_: Room, participantDidConnect _: RemoteParticipant) {
        listener?.participantJoined()
    }

    func room(_: Room, didStartReconnectWithMode _: ReconnectMode) {
        listener?.reconnecting()
    }

    func room(_: Room, didCompleteReconnectWithMode _: ReconnectMode) {
        listener?.reconnected()
    }

    func room(_: Room, didDisconnectWithError _: LiveKitError?) {
        listener?.disconnected()
    }
}
