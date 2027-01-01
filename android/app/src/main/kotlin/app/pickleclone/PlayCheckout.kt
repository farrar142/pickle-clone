package app.pickleclone

import android.app.Activity
import app.pickleclone.ui.StoreBought
import app.pickleclone.ui.StoreCheckout
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.ConsumeParams
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams

/** Play 결제의 일회성 상품. 확인은 서버가 하고, 서버가 확인한 뒤에 소모한다. */
internal class PlayCheckout(private val activity: Activity) : StoreCheckout {
    override val platform = "android"

    private var waiting: ((StoreBought?) -> Unit)? = null

    private val listener = PurchasesUpdatedListener { result, purchases ->
        val done = waiting ?: return@PurchasesUpdatedListener
        waiting = null
        done(if (result.ok) purchases?.firstNotNullOfOrNull(::bought) else null)
    }

    private val client by lazy {
        BillingClient.newBuilder(activity)
            .setListener(listener)
            .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
            .enableAutoServiceReconnection()
            .build()
    }

    private val BillingResult.ok get() = responseCode == BillingClient.BillingResponseCode.OK

    /** 결제 대기 중인 것은 돈이 나가기 전이라 뺀다. */
    private fun bought(purchase: Purchase): StoreBought? =
        if (purchase.purchaseState != Purchase.PurchaseState.PURCHASED) null
        else purchase.products.firstOrNull()?.let { StoreBought(purchase.purchaseToken, it) }

    private fun connected(then: (Boolean) -> Unit) {
        if (client.isReady) return then(true)
        var answered = false
        client.startConnection(
            object : BillingClientStateListener {
                override fun onBillingSetupFinished(result: BillingResult) {
                    if (answered) return
                    answered = true
                    then(result.ok)
                }

                // 다시 잇는 것은 라이브러리가 한다.
                override fun onBillingServiceDisconnected() = Unit
            },
        )
    }

    override fun buy(productId: String, orderId: String, done: (StoreBought?) -> Unit) = connected { ready ->
        if (!ready) return@connected done(null)
        val product = QueryProductDetailsParams.Product.newBuilder().setProductId(productId).setProductType(BillingClient.ProductType.INAPP).build()
        client.queryProductDetailsAsync(QueryProductDetailsParams.newBuilder().setProductList(listOf(product)).build()) { _, found ->
            activity.runOnUiThread {
                val details = found.productDetailsList.firstOrNull() ?: return@runOnUiThread done(null)
                waiting = done
                val params = BillingFlowParams.newBuilder()
                    .setProductDetailsParamsList(listOf(BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(details).build()))
                    .setObfuscatedAccountId(orderId)
                    .build()
                if (!client.launchBillingFlow(activity, params).ok) {
                    waiting = null
                    done(null)
                }
            }
        }
    }

    override fun unfinished(done: (List<StoreBought>) -> Unit) = connected { ready ->
        if (!ready) return@connected done(emptyList())
        client.queryPurchasesAsync(QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.INAPP).build()) { result, purchases ->
            done(if (result.ok) purchases.mapNotNull(::bought) else emptyList())
        }
    }

    override fun finish(receipt: String) = connected { ready ->
        if (ready) client.consumeAsync(ConsumeParams.newBuilder().setPurchaseToken(receipt).build()) { _, _ -> }
    }
}
