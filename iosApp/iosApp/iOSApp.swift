import PickleShared
import SwiftUI
import UIKit

@main
struct iOSApp: App {
    private let pickle = IosApp(
        serverUrl: setting("PickleServerURL"),
        appScheme: setting("PickleAppScheme"),
        allowLocalHttp: isDebug,
        appVersion: setting("CFBundleShortVersionString"),
        model: UIDevice.current.model,
        phoneKey: developmentPhoneKey(),
        newCallEngine: { LiveKitCallEngine() }
    )

    var body: some Scene {
        WindowGroup {
            // 안전 영역과 키보드는 Compose 가 다룬다.
            Root(pickle: pickle)
                .ignoresSafeArea()
                .onOpenURL { pickle.openUrl(url: $0.absoluteString) }
        }
    }
}

struct Root: UIViewControllerRepresentable {
    let pickle: IosApp

    func makeUIViewController(context: Context) -> UIViewController {
        pickle.viewController()
    }

    func updateUIViewController(_ uiViewController: UIViewController, context: Context) {}
}

private func setting(_ key: String) -> String {
    Bundle.main.object(forInfoDictionaryKey: key) as? String ?? ""
}

#if DEBUG
private let isDebug = true
#else
private let isDebug = false
#endif

private func developmentPhoneKey() -> ProtocolPhoneKey? {
    #if DEBUG && targetEnvironment(simulator)
    return SoftwarePhoneKey()
    #else
    return nil
    #endif
}
