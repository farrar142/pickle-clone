package app.pickleclone

import android.app.Activity
import app.pickleclone.ui.SharedPrefsDisplayStore
import app.pickleclone.ui.StoreReview
import com.google.android.play.core.review.ReviewManagerFactory

/** 장터에서 받지 않은 앱이나 장터가 한도에 닿은 때는 아무것도 뜨지 않는다. */
fun playStoreReview(activity: Activity): StoreReview = StoreReview(SharedPrefsDisplayStore(activity, "pickle_review")) {
    val manager = ReviewManagerFactory.create(activity)
    manager.requestReviewFlow().addOnCompleteListener { task ->
        if (task.isSuccessful) manager.launchReviewFlow(activity, task.result)
    }
}
