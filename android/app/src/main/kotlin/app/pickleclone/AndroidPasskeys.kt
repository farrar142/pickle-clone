package app.pickleclone

import android.app.Activity
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.CreateCredentialException
import androidx.credentials.exceptions.GetCredentialException

/** 안드로이드의 패스키 창(Credential Manager). 취소·없음·지원하지 않음은 모두 null. */
class AndroidPasskeys(private val activity: Activity) : Passkeys {
    private val credentials by lazy { CredentialManager.create(activity) }

    override suspend fun create(optionsJson: String): String? = try {
        (credentials.createCredential(activity, CreatePublicKeyCredentialRequest(optionsJson)) as? CreatePublicKeyCredentialResponse)?.registrationResponseJson
    } catch (_: CreateCredentialException) {
        null
    }

    override suspend fun get(optionsJson: String): String? = try {
        val request = GetCredentialRequest(listOf(GetPublicKeyCredentialOption(optionsJson)))
        (credentials.getCredential(activity, request).credential as? PublicKeyCredential)?.authenticationResponseJson
    } catch (_: GetCredentialException) {
        null
    }
}
