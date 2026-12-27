#if DEBUG && targetEnvironment(simulator)
import CryptoKit
import Foundation
import PickleShared

/// Secure Enclave 가 없는 시뮬레이터의 폰 키. 키를 `UserDefaults` 에 두므로 개발 빌드에서만 쓴다.
final class SoftwarePhoneKey: ProtocolPhoneKey {
    private static let defaultsKey = "app.pickleclone.debug.phone-key"

    private lazy var key: P256.Signing.PrivateKey = {
        if let saved = UserDefaults.standard.data(forKey: Self.defaultsKey), let key = try? P256.Signing.PrivateKey(rawRepresentation: saved) {
            return key
        }
        let key = P256.Signing.PrivateKey()
        UserDefaults.standard.set(key.rawRepresentation, forKey: Self.defaultsKey)
        return key
    }()

    var publicKey: String { base64Url(key.publicKey.derRepresentation) }

    func sign(text: String) -> String {
        // 메모리의 키로 서명하는 것은 실패하지 않는다.
        base64Url(try! key.signature(for: Data(text.utf8)).derRepresentation)
    }

    private func base64Url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
#endif
