package kr.co.sandcorp.pickle.vault

import android.content.Context
import com.google.android.gms.auth.blockstore.Blockstore
import com.google.android.gms.auth.blockstore.DeleteBytesRequest
import com.google.android.gms.auth.blockstore.RetrieveBytesRequest
import com.google.android.gms.auth.blockstore.StoreBytesData
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailabilityLight
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.Tasks
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit

/** Google Play services 의 Block Store. Play services 가 없는 기기에서는 비어 있는 것으로 본다. */
class PlayBlockStore(context: Context) : BlockStore {
    private val app = context.applicationContext
    private val client by lazy { Blockstore.getClient(app) }

    override fun get(key: String): ByteArray? {
        if (!available()) return null
        val request = RetrieveBytesRequest.Builder().setKeys(listOf(key)).build()
        return try {
            await(client.retrieveBytes(request)).blockstoreDataMap[key]?.bytes
        } catch (e: ExecutionException) {
            if ((e.cause as? ApiException)?.statusCode == CommonStatusCodes.API_NOT_CONNECTED) null else throw e
        }
    }

    override fun put(key: String, bytes: ByteArray, cloud: Boolean) {
        if (!available()) return
        val data = StoreBytesData.Builder().setKey(key).setBytes(bytes).setShouldBackupToCloud(cloud).build()
        await(client.storeBytes(data))
    }

    override fun remove(key: String) {
        if (!available()) return
        await(client.deleteBytes(DeleteBytesRequest.Builder().setKeys(listOf(key)).build()))
    }

    override fun isEndToEndEncrypted(): Boolean = available() && await(client.isEndToEndEncryptionAvailable)

    private fun available() = GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(app) == ConnectionResult.SUCCESS

    private fun <T> await(task: Task<T>): T = Tasks.await(task, TIMEOUT_SECONDS, TimeUnit.SECONDS)

    private companion object {
        const val TIMEOUT_SECONDS = 10L
    }
}
