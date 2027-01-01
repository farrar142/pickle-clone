package app.pickleclone.ui

import platform.StoreKit.SKStoreReviewController
import platform.UIKit.UIApplication
import platform.UIKit.UIWindowScene

/** 뜨는지는 앱 장터가 정한다. */
fun requestStoreReview() {
    val scene = UIApplication.sharedApplication.connectedScenes.filterIsInstance<UIWindowScene>().firstOrNull() ?: return
    SKStoreReviewController.requestReviewInScene(scene)
}
