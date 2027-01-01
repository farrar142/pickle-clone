import AVFAudio
import CallKit
import LiveKit
import PickleShared

/// 거는 통화를 CallKit 의 시스템 통화로 올린다. 올린 동안 오디오 세션은 시스템이 켜고 끈다.
/// 모든 호출은 메인에서 한다.
final class PickleSystemCall: NSObject, SystemCallDevice, CXProviderDelegate, @unchecked Sendable {
    nonisolated(unsafe) private static let audio = SystemCallAudioFactoryKt.systemCallAudio(session: LiveKitAudioSession())

    /// 시스템 통화가 오디오를 쥐고 있다.
    static var holdsAudio: Bool { audio.holds }

    private lazy var provider: CXProvider = {
        let configuration = CXProviderConfiguration()
        configuration.supportsVideo = false
        configuration.maximumCallGroups = 1
        configuration.maximumCallsPerCallGroup = 1
        configuration.supportedHandleTypes = [.generic]
        configuration.includesCallsInRecents = false
        let provider = CXProvider(configuration: configuration)
        provider.setDelegate(self, queue: nil)
        return provider
    }()
    private let controller = CXCallController()
    private var call: UUID?
    private var name = ""
    private var listener: SystemCallListener?
    private var muted = false

    static func releaseAudio() {
        LiveKitAudioSession().release()
    }

    func start(name: String, listener: SystemCallListener) {
        // 시뮬레이터에는 통화 화면이 없어 시스템이 올리자마자 끊는다. 올리지 않고 통화를 잇는다.
        #if !targetEnvironment(simulator)
        let id = UUID()
        _ = provider
        call = id
        self.name = name
        self.listener = listener
        muted = false
        // 시스템이 세션을 켜기 전에는 소리를 시작하지 않는다.
        Self.audio.starting()
        let action = CXStartCallAction(call: id, handle: CXHandle(type: .generic, value: "pickle"))
        action.contactIdentifier = name
        request(action) { [weak self] in
            guard let self, call == id else { return }
            // 올리지 못해도 통화는 이어진다.
            call = nil
            Self.audio.failed()
        }
        #endif
    }

    func connected() {
        if let call { provider.reportOutgoingCall(with: call, connectedAt: nil) }
    }

    func setMuted(muted: Bool) {
        guard let call, self.muted != muted else { return }
        self.muted = muted
        request(CXSetMutedCallAction(call: call, muted: muted)) {}
    }

    func end() {
        listener = nil
        Self.audio.ended()
        guard let id = call else { return }
        call = nil
        request(CXEndCallAction(call: id)) { [weak self] in
            self?.provider.reportCall(with: id, endedAt: nil, reason: .failed)
        }
    }

    private func request(_ action: CXAction, failed: @escaping @Sendable () -> Void) {
        controller.request(CXTransaction(action: action)) { error in
            guard let error else { return }
            NSLog("SystemCall: %@", String(describing: (error as NSError).code))
            DispatchQueue.main.async(execute: failed)
        }
    }

    /// 시스템 쪽에서 끝났다.
    private func endedBySystem(otherCall: Bool) {
        let told = listener
        call = nil
        listener = nil
        Self.audio.ended()
        told?.ended(otherCall: otherCall)
    }

    func providerDidReset(_: CXProvider) {
        if call != nil { endedBySystem(otherCall: true) }
        Self.audio.ended()
    }

    func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        // 끝낸 뒤에 늦게 온 시작은 거절한다.
        guard action.callUUID == call else { return action.fail() }
        try? AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP, .allowBluetoothA2DP])
        action.fulfill()
        let update = CXCallUpdate()
        update.localizedCallerName = name
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        update.hasVideo = false
        provider.reportCall(with: action.callUUID, updated: update)
        provider.reportOutgoingCall(with: action.callUUID, startedConnectingAt: nil)
    }

    func provider(_: CXProvider, perform action: CXEndCallAction) {
        action.fulfill()
        // 앱이 끝낸 것은 이미 `call` 을 비웠다.
        guard action.callUUID == call else { return }
        let other = CXCallObserver().calls.contains { $0.uuid != action.callUUID && !$0.hasEnded }
        endedBySystem(otherCall: other)
    }

    func provider(_: CXProvider, perform action: CXSetMutedCallAction) {
        action.fulfill()
        guard action.callUUID == call, muted != action.isMuted else { return }
        muted = action.isMuted
        listener?.muted(muted: muted)
    }

    func provider(_: CXProvider, perform action: CXSetHeldCallAction) {
        action.fulfill()
        // 보류하면 마이크가 다른 전화를 듣지 않게 끝낸다.
        guard action.isOnHold, action.callUUID == call else { return }
        let id = action.callUUID
        endedBySystem(otherCall: true)
        provider.reportCall(with: id, endedAt: nil, reason: .remoteEnded)
    }

    func provider(_: CXProvider, didActivate _: AVAudioSession) {
        Self.audio.activated()
    }

    func provider(_: CXProvider, didDeactivate _: AVAudioSession) {
        Self.audio.deactivated()
    }
}

/// LiveKit 의 오디오 세션.
private final class LiveKitAudioSession: CallAudioSession {
    func take() {
        AudioManager.shared.audioSession.isAutomaticConfigurationEnabled = false
        try? AudioManager.shared.setEngineAvailability(.none)
    }

    func release() {
        AudioManager.shared.audioSession.isAutomaticConfigurationEnabled = true
        try? AudioManager.shared.setEngineAvailability(.default)
    }

    func setRunning(running: Bool) {
        try? AudioManager.shared.setEngineAvailability(running ? .default : .none)
    }
}
