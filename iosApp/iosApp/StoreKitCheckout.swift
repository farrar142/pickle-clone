import StoreKit
import PickleShared

/// StoreKit 2 의 소모성 상품. 확인은 서버가 하고, 서버가 확인한 뒤에 끝낸다.
final class StoreKitCheckout: StoreCheckout {
    let platform = "ios"

    func buy(productId: String, orderId: String, done: @escaping (StoreBought?) -> Void) {
        Task { @MainActor in
            guard let token = UUID(uuidString: orderId),
                  let product = try? await Product.products(for: [productId]).first,
                  let result = try? await product.purchase(options: [.appAccountToken(token)]),
                  case .success(let verification) = result,
                  case .verified(let transaction) = verification
            else { return done(nil) }
            done(bought(transaction))
        }
    }

    func unfinished(done: @escaping ([StoreBought]) -> Void) {
        Task { @MainActor in
            var found: [StoreBought] = []
            for await verification in Transaction.unfinished {
                if case .verified(let transaction) = verification { found.append(bought(transaction)) }
            }
            done(found)
        }
    }

    func finish(receipt: String) {
        Task {
            for await verification in Transaction.unfinished {
                if case .verified(let transaction) = verification, String(transaction.id) == receipt {
                    await transaction.finish()
                }
            }
        }
    }

    private func bought(_ transaction: Transaction) -> StoreBought {
        StoreBought(receipt: String(transaction.id), productId: transaction.productID)
    }
}
