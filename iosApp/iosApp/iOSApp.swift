import PickleShared
import SwiftUI
import UIKit

@main
struct iOSApp: App {
    var body: some Scene {
        WindowGroup {
            SampleCard().ignoresSafeArea()
        }
    }
}

struct SampleCard: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> UIViewController {
        SampleCardViewControllerKt.SampleCardViewController()
    }

    func updateUIViewController(_ uiViewController: UIViewController, context: Context) {}
}
