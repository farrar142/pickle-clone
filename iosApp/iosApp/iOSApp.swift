import BackgroundTasks
import PickleShared
import SwiftUI
import UIKit
import WidgetKit

@main
struct iOSApp: App {
    private let pickle: IosApp
    @UIApplicationDelegateAdaptor(PickleAppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var scenePhase

    init() {
        let push = PicklePush.make()
        let pickle = IosApp(
            serverUrl: setting("PickleServerURL"),
            appScheme: setting("PickleAppScheme"),
            allowLocalHttp: isDebug,
            appVersion: setting("CFBundleShortVersionString"),
            appBuild: setting("CFBundleVersion"),
            model: UIDevice.current.model,
            phoneKey: developmentPhoneKey(),
            newCallEngine: { LiveKitCallEngine() },
            systemCall: PickleSystemCall(),
            allowRemoteHttp: isDeviceTest,
            widgetGroup: setting("PickleAppGroup"),
            widgetKeychainGroup: setting("PickleKeychainGroup"),
            widgetReloader: TimelineReloader(),
            liveUrl: setting("PickleLiveURL"),
            vaultNodeTrust: setting("PickleVaultNodeTrust"),
            keySync: setting("PickleKeySync"),
            otherServerUrl: setting("PickleOtherServerURL"),
            testBuild: isDebug || isDeviceTest,
            alarms: PickleAlarms(),
            push: push,
            activities: PickleLiveActivities(push: push != nil),
            checkout: StoreKitCheckout()
        )
        self.pickle = pickle
        PickleAppDelegate.open = { pickle.openNotification(type: $0, cardId: $1, phoneCallId: $2) }
        PickleAppDelegate.presents = { KotlinBoolean(value: pickle.presents(type: $0, phoneCallId: $1)) }
        PickleAppDelegate.reply = { pickle.reply(text: $0, done: $1) }
        // 위젯 버튼의 인텐트는 앱 프로세스에서 돈다.
        WidgetRequests.handler = { pickle.openFromWidget(call: $0 == .call) }
        WidgetRequests.sound = { pickle.soundAction(key: $0) }
    }

    var body: some Scene {
        WindowGroup {
            // 안전 영역과 키보드는 Compose 가 다룬다.
            Root(pickle: pickle)
                .ignoresSafeArea()
                .onOpenURL { pickle.openUrl(url: $0.absoluteString) }
                // 위젯의 몸통을 누르면 채팅이다.
                .onContinueUserActivity(pickleWidgetKind) { _ in pickle.openFromWidget(call: false) }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { scheduleKeepAccess() }
        }
        // 백그라운드 새로 고침. 켜 둔 접근의 유지 기간을 다시 시작한다.
        .backgroundTask(.appRefresh(keepAccessTask)) { @MainActor in
            scheduleKeepAccess()
            await withCheckedContinuation { continuation in
                pickle.refreshInBackground { continuation.resume() }
            }
        }
    }
}

private let keepAccessTask = "app.pickleclone.keep-access"

/// 시스템이 고른 때에 한 번 깨운다. 하루보다 자주 바라지 않는다(가장 짧은 유지 기간이 하루다).
private func scheduleKeepAccess() {
    let request = BGAppRefreshTaskRequest(identifier: keepAccessTask)
    request.earliestBeginDate = Date(timeIntervalSinceNow: 6 * 3600)
    try? BGTaskScheduler.shared.submit(request)
}

struct Root: UIViewControllerRepresentable {
    let pickle: IosApp

    func makeUIViewController(context: Context) -> UIViewController {
        pickle.viewController()
    }

    func updateUIViewController(_ uiViewController: UIViewController, context: Context) {}
}

private final class TimelineReloader: NSObject, WidgetReloader {
    func reload() {
        WidgetCenter.shared.reloadAllTimelines()
    }
}

private func setting(_ key: String) -> String {
    Bundle.main.object(forInfoDictionaryKey: key) as? String ?? ""
}

#if DEBUG
private let isDebug = true
#else
private let isDebug = false
#endif

// `DeviceTest.xcconfig` 로 지은 실기기 시험 빌드.
#if DEBUG && PICKLE_DEVICE_TEST
private let isDeviceTest = true
#else
private let isDeviceTest = false
#endif

private func developmentPhoneKey() -> ProtocolPhoneKey? {
    #if DEBUG && targetEnvironment(simulator)
    return SoftwarePhoneKey()
    #else
    return nil
    #endif
}
