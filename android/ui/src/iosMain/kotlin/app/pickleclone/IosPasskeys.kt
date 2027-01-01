@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class, kotlinx.cinterop.BetaInteropApi::class)

package app.pickleclone

import app.pickleclone.protocol.WireJson
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import platform.AuthenticationServices.ASAuthorization
import platform.AuthenticationServices.ASAuthorizationController
import platform.AuthenticationServices.ASAuthorizationControllerDelegateProtocol
import platform.AuthenticationServices.ASAuthorizationControllerPresentationContextProvidingProtocol
import platform.AuthenticationServices.ASAuthorizationPlatformPublicKeyCredentialAssertion
import platform.AuthenticationServices.ASAuthorizationPlatformPublicKeyCredentialProvider
import platform.AuthenticationServices.ASAuthorizationPlatformPublicKeyCredentialRegistration
import platform.AuthenticationServices.ASAuthorizationPublicKeyCredentialUserVerificationPreferenceRequired
import platform.AuthenticationServices.ASAuthorizationRequest
import platform.AuthenticationServices.ASPresentationAnchor
import platform.Foundation.NSData
import platform.Foundation.NSError
import platform.Foundation.base64EncodedStringWithOptions
import platform.Foundation.create
import platform.UIKit.UIApplication
import platform.UIKit.UIWindow
import platform.darwin.NSObject
import kotlin.coroutines.resume
import kotlin.io.encoding.Base64

private val url = Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT_OPTIONAL)

private fun String.data(): NSData {
    val bytes = url.decode(this)
    return bytes.usePinned { NSData.create(bytes = if (bytes.isEmpty()) null else it.addressOf(0), length = bytes.size.toULong()) }
}

private fun NSData.text(): String = base64EncodedStringWithOptions(0u).replace('+', '-').replace('/', '_').trimEnd('=')

private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content

/** 아이폰의 패스키 창. 서버의 WebAuthn JSON 을 읽어 요청을 만들고 답을 같은 꼴의 JSON 으로 돌려준다. */
class IosPasskeys : Passkeys {
    override suspend fun create(optionsJson: String): String? {
        val options = WireJson.parseToJsonElement(optionsJson).jsonObject
        val user = options.getValue("user").jsonObject
        val provider = ASAuthorizationPlatformPublicKeyCredentialProvider(options.getValue("rp").jsonObject.text("id"))
        val request = provider.createCredentialRegistrationRequestWithChallenge(options.text("challenge").data(), user.text("name"), user.text("id").data())
        request.userVerificationPreference = ASAuthorizationPublicKeyCredentialUserVerificationPreferenceRequired
        val made = ask(request) as? ASAuthorizationPlatformPublicKeyCredentialRegistration ?: return null
        val attestation = made.rawAttestationObject ?: return null
        return answer(made.credentialID) {
            put("clientDataJSON", made.rawClientDataJSON.text())
            put("attestationObject", attestation.text())
        }
    }

    override suspend fun get(optionsJson: String): String? {
        val options = WireJson.parseToJsonElement(optionsJson).jsonObject
        val provider = ASAuthorizationPlatformPublicKeyCredentialProvider(options.text("rpId"))
        val request = provider.createCredentialAssertionRequestWithChallenge(options.text("challenge").data())
        request.userVerificationPreference = ASAuthorizationPublicKeyCredentialUserVerificationPreferenceRequired
        val found = ask(request) as? ASAuthorizationPlatformPublicKeyCredentialAssertion ?: return null
        val authenticator = found.rawAuthenticatorData ?: return null
        val signature = found.signature ?: return null
        return answer(found.credentialID) {
            put("clientDataJSON", found.rawClientDataJSON.text())
            put("authenticatorData", authenticator.text())
            put("signature", signature.text())
            found.userID?.let { put("userHandle", it.text()) }
        }
    }

    private fun answer(id: NSData, response: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit): String = buildJsonObject {
        put("id", id.text())
        put("rawId", id.text())
        put("type", "public-key")
        putJsonObject("response", response)
        putJsonObject("clientExtensionResults") {}
    }.toString()

    // 컨트롤러는 대리자를 약하게 잡으므로 답이 올 때까지 여기서 잡는다.
    private var running: Any? = null

    private suspend fun ask(request: ASAuthorizationRequest): Any? = suspendCancellableCoroutine { waiting ->
        val delegate = object : NSObject(), ASAuthorizationControllerDelegateProtocol, ASAuthorizationControllerPresentationContextProvidingProtocol {
            override fun authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization: ASAuthorization) {
                running = null
                if (waiting.isActive) waiting.resume(didCompleteWithAuthorization.credential)
            }

            override fun authorizationController(controller: ASAuthorizationController, didCompleteWithError: NSError) {
                running = null
                if (waiting.isActive) waiting.resume(null)
            }

            override fun presentationAnchorForAuthorizationController(controller: ASAuthorizationController): ASPresentationAnchor =
                UIApplication.sharedApplication.keyWindow ?: UIWindow()
        }
        val controller = ASAuthorizationController(listOf(request))
        controller.delegate = delegate
        controller.presentationContextProvider = delegate
        running = delegate to controller
        controller.performRequests()
    }
}
