import UIKit
import UniformTypeIdentifiers

/// 다른 앱의 「공유」에서 받은 것을 App Group 에 담는다(명세 21 §16.30).
/// 보내지 않는다. 앱을 열면 입력칸에 채워진다.
final class ShareViewController: UIViewController {
    private let label = UILabel()
    private let done = UIButton(type: .system)

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        label.font = .preferredFont(forTextStyle: .body)
        label.adjustsFontForContentSizeCategory = true
        label.numberOfLines = 0
        label.textAlignment = .center
        label.text = NSLocalizedString("share.saving", comment: "")
        done.setTitle(NSLocalizedString("share.done", comment: ""), for: .normal)
        done.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        done.isEnabled = false
        done.addTarget(self, action: #selector(close), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [label, done])
        stack.axis = .vertical
        stack.spacing = 24
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor),
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])
        Task { await save() }
    }

    @objc private func close() {
        extensionContext?.completeRequest(returningItems: nil)
    }

    private func save() async {
        let saved = await store()
        label.text = NSLocalizedString(saved ? "share.saved" : "share.failed", comment: "")
        done.isEnabled = true
    }

    /// 한 번의 공유를 폴더 하나에 담는다. 다 쓴 뒤에 이름을 바꿔 앱이 쓰다 만 것을 읽지 않게 한다.
    private func store() async -> Bool {
        let files = FileManager.default
        guard
            let group = Bundle.main.object(forInfoDictionaryKey: "PickleAppGroup") as? String, !group.isEmpty,
            let container = files.containerURL(forSecurityApplicationGroupIdentifier: group)
        else { return false }
        let inbox = container.appendingPathComponent("share-inbox", isDirectory: true)
        let id = UUID().uuidString
        let draft = inbox.appendingPathComponent("\(id).tmp", isDirectory: true)
        guard (try? files.createDirectory(at: draft, withIntermediateDirectories: true)) != nil else { return false }

        var texts: [String] = []
        var count = 0
        var complete = true
        let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
        for (item, provider) in items.flatMap({ item in (item.attachments ?? []).map { (item, $0) } }) {
            let folder = draft.appendingPathComponent(String(format: "%02d", count), isDirectory: true)
            if let type = fileType(of: provider) {
                if await copy(provider, type, into: folder) { count += 1 } else { complete = false }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                if let url = await load(provider, URL.self) { texts.append(url.absoluteString) } else { complete = false }
            } else if let text = await load(provider, String.self) ?? item.attributedContentText?.string {
                // 보내는 앱에 따라 글이 문자열로 읽히지 않고 항목의 본문에만 온다.
                texts.append(text)
            } else {
                complete = false
            }
        }
        if !texts.isEmpty {
            let joined = String(texts.joined(separator: "\n").prefix(20_000))
            if (try? joined.write(to: draft.appendingPathComponent("text.txt"), atomically: true, encoding: .utf8)) == nil { complete = false }
        }
        guard complete, count > 0 || !texts.isEmpty, (try? files.moveItem(at: draft, to: inbox.appendingPathComponent(id))) != nil else {
            try? files.removeItem(at: draft)
            return false
        }
        return true
    }

    /// 파일로 받을 형식. 글과 웹 주소는 nil.
    private func fileType(of provider: NSItemProvider) -> String? {
        let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
        if let media = types.first(where: { $0.conforms(to: .image) || $0.conforms(to: .movie) || $0.conforms(to: .audio) }) {
            return media.identifier
        }
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) || provider.suggestedName?.contains(".") == true {
            return types.first(where: { $0.conforms(to: .data) && !$0.conforms(to: .url) })?.identifier ?? UTType.data.identifier
        }
        return types.first(where: { $0.conforms(to: .data) && !$0.conforms(to: .text) && !$0.conforms(to: .url) })?.identifier
    }

    private func copy(_ provider: NSItemProvider, _ type: String, into folder: URL) async -> Bool {
        await withCheckedContinuation { waiting in
            // 받은 파일은 이 블록 안에서만 있다.
            _ = provider.loadFileRepresentation(forTypeIdentifier: type) { url, _ in
                guard let url else { return waiting.resume(returning: false) }
                do {
                    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                    try FileManager.default.copyItem(at: url, to: folder.appendingPathComponent(url.lastPathComponent))
                    waiting.resume(returning: true)
                } catch {
                    waiting.resume(returning: false)
                }
            }
        }
    }

    private func load<T: _ObjectiveCBridgeable>(_ provider: NSItemProvider, _ type: T.Type) async -> T? where T._ObjectiveCType: NSItemProviderReading {
        await withCheckedContinuation { waiting in
            _ = provider.loadObject(ofClass: type) { value, _ in waiting.resume(returning: value) }
        }
    }
}
