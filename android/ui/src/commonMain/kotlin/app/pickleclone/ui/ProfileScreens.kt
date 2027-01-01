package app.pickleclone.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.AccountProfile
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ProfileEdit
import app.pickleclone.protocol.UserProfile
import app.pickleclone.protocol.deleteProfilePhoto
import app.pickleclone.protocol.follow
import app.pickleclone.protocol.myProfile
import app.pickleclone.protocol.myProfilePhoto
import app.pickleclone.protocol.putProfilePhoto
import app.pickleclone.protocol.saveProfile
import app.pickleclone.protocol.userPhoto
import app.pickleclone.protocol.userProfile
import app.pickleclone.ui.peer.rememberShareOut
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.artifact_close
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.profile_bio
import app.pickleclone.ui.resources.profile_conflict
import app.pickleclone.ui.resources.profile_edit
import app.pickleclone.ui.resources.profile_follow
import app.pickleclone.ui.resources.profile_follow_failed
import app.pickleclone.ui.resources.profile_light_intro
import app.pickleclone.ui.resources.profile_load_failed
import app.pickleclone.ui.resources.account_profile_name
import app.pickleclone.ui.resources.profile_photo
import app.pickleclone.ui.resources.profile_photo_change
import app.pickleclone.ui.resources.profile_photo_remove
import app.pickleclone.ui.resources.profile_pronouns
import app.pickleclone.ui.resources.profile_reload
import app.pickleclone.ui.resources.profile_retry
import app.pickleclone.ui.resources.profile_save
import app.pickleclone.ui.resources.profile_save_failed
import app.pickleclone.ui.resources.profile_share
import app.pickleclone.ui.resources.profile_unavailable
import app.pickleclone.ui.resources.profile_unfollow
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

private const val PHOTO_SIDE = 512
private const val PHOTO_MAX = 2L * 1024 * 1024

/** 내 계정 프로필: 보기·편집·저장·링크 공유(명세 21 §16.7). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun MyProfileScreen() {
    val server = LocalProactive.current.server ?: return
    val scope = rememberCoroutineScope()
    var profile by remember { mutableStateOf<AccountProfile?>(null) }
    var loadFailed by remember { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }
    // 편집 중이면 적고 있는 값. [ProfileEdit.version] 은 편집을 시작한 때의 것이다.
    var editing by remember { mutableStateOf<ProfileEdit?>(null) }
    var error by remember { mutableStateOf<StringResource?>(null) }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(attempt) {
        loadFailed = false
        val r = server.sessions.authorized { server.api.myProfile(it) }
        if (r is ApiResult.Ok) profile = r.value else loadFailed = true
    }
    fun change(request: suspend () -> ApiResult<AccountProfile>) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            when (val r = request()) {
                is ApiResult.Ok -> {
                    profile = r.value
                    editing = null
                }
                else -> error = if ((r as? ApiResult.Failure)?.error?.code == "profile_conflict") Res.string.profile_conflict else Res.string.profile_save_failed
            }
            busy = false
        }
    }
    val picker = rememberAttachmentPicker { picked ->
        val source = picked.firstOrNull() ?: return@rememberAttachmentPicker
        val version = profile?.version ?: return@rememberAttachmentPicker
        change {
            val file = source.load(PHOTO_MAX)
            if (file == null || file.size > PHOTO_MAX) ApiResult.Failure(413, null)
            else server.sessions.authorized { server.api.putProfilePhoto(it, version, file.path, file.mime) }
        }
    }
    val out = rememberShareOut()
    val shown = profile
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(PickleTheme.spacing.screenHorizontal),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
    ) {
        if (shown == null) {
            if (loadFailed) {
                ErrorBox(stringResource(Res.string.profile_load_failed))
                PickleButton(stringResource(Res.string.profile_retry), { attempt++ }, Modifier.fillMaxWidth(), ButtonKind.Text)
            }
            return@Column
        }
        // 충돌 뒤에는 새 내용을 불러와야 한다. 먼저 저장된 것을 말없이 덮지 않는다.
        error?.let { ErrorBox(stringResource(it)) }
        if (error == Res.string.profile_conflict) {
            PickleButton(stringResource(Res.string.profile_reload), {
                error = null
                editing = null
                profile = null
                attempt++
            }, Modifier.fillMaxWidth(), ButtonKind.Text)
        }
        val form = editing
        if (form == null) {
            ProfilePhoto(shown.hasPhoto, shown.version) { server.sessions.authorized { server.api.myProfilePhoto(it) } }
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                PickleButton(stringResource(Res.string.profile_photo_change), { picker.photos(1) }, kind = ButtonKind.Text, enabled = !busy)
                if (shown.hasPhoto) PickleButton(stringResource(Res.string.profile_photo_remove), { change { server.sessions.authorized { server.api.deleteProfilePhoto(it, shown.version) } } }, kind = ButtonKind.Text, enabled = !busy)
            }
            ProfileText(shown.name, shown.pronouns, shown.lightIntro, shown.bio)
            PickleButton(stringResource(Res.string.profile_edit), { error = null; editing = ProfileEdit(shown.version, shown.name, shown.pronouns, shown.bio, shown.lightIntro) }, Modifier.fillMaxWidth())
            PickleButton(stringResource(Res.string.profile_share), { out.share(shown.link) }, Modifier.fillMaxWidth(), ButtonKind.Text)
        } else {
            PickleField(form.name, { editing = form.copy(name = it.take(40)) }, stringResource(Res.string.account_profile_name))
            PickleField(form.pronouns, { editing = form.copy(pronouns = it.take(30)) }, stringResource(Res.string.profile_pronouns))
            PickleField(form.lightIntro, { editing = form.copy(lightIntro = it.take(60)) }, stringResource(Res.string.profile_light_intro))
            PickleField(form.bio, { editing = form.copy(bio = it.take(300)) }, stringResource(Res.string.profile_bio), singleLine = false)
            PickleButton(
                stringResource(Res.string.profile_save),
                { change { server.sessions.authorized { server.api.saveProfile(it, form) } } },
                Modifier.fillMaxWidth(),
                enabled = !busy && form.name.isNotBlank() && error != Res.string.profile_conflict,
            )
            PickleButton(stringResource(Res.string.cancel), { error = null; editing = null }, Modifier.fillMaxWidth(), ButtonKind.Text)
        }
    }
}

private sealed interface Opened {
    data object Loading : Opened
    data object Unavailable : Opened
    data object Failed : Opened
    data class Shown(val profile: UserProfile) : Opened
}

/** 프로필 링크로 연 남의 프로필. */
@Composable
fun UserProfileDialog(publicId: String, onClose: () -> Unit) {
    val server = LocalProactive.current.server ?: return
    val scope = rememberCoroutineScope()
    var attempt by remember(publicId) { mutableIntStateOf(0) }
    var state by remember(publicId) { mutableStateOf<Opened>(Opened.Loading) }
    var followFailed by remember(publicId) { mutableStateOf(false) }
    var busy by remember(publicId) { mutableStateOf(false) }
    LaunchedEffect(publicId, attempt) {
        state = when (val r = server.sessions.authorized { server.api.userProfile(it, publicId) }) {
            is ApiResult.Ok -> Opened.Shown(r.value)
            is ApiResult.Failure -> if (r.status == 404) Opened.Unavailable else Opened.Failed
            else -> Opened.Failed
        }
    }
    PickleDialog(onDismissRequest = onClose) {
        Column(
            Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface, PickleTheme.shapes.card).verticalScroll(rememberScrollState()).padding(PickleTheme.spacing.cardPadding),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        ) {
            when (val s = state) {
                Opened.Loading -> Unit
                Opened.Unavailable -> Text(stringResource(Res.string.profile_unavailable))
                Opened.Failed -> {
                    ErrorBox(stringResource(Res.string.profile_load_failed))
                    PickleButton(stringResource(Res.string.profile_retry), { state = Opened.Loading; attempt++ }, Modifier.fillMaxWidth(), ButtonKind.Text)
                }
                is Opened.Shown -> {
                    val p = s.profile
                    ProfilePhoto(p.hasPhoto, 0) { server.sessions.authorized { server.api.userPhoto(it, publicId) } }
                    ProfileText(p.name, p.pronouns, p.lightIntro, p.bio)
                    if (followFailed) ErrorBox(stringResource(Res.string.profile_follow_failed))
                    if (!p.self) {
                        PickleButton(
                            stringResource(if (p.following) Res.string.profile_unfollow else Res.string.profile_follow),
                            {
                                busy = true
                                followFailed = false
                                scope.launch {
                                    val r = server.sessions.authorized { server.api.follow(it, publicId, !p.following) }
                                    if (r is ApiResult.Ok) state = Opened.Shown(p.copy(following = !p.following)) else followFailed = true
                                    busy = false
                                }
                            },
                            Modifier.fillMaxWidth(),
                            if (p.following) ButtonKind.Text else ButtonKind.Primary,
                            !busy,
                        )
                    }
                }
            }
            PickleButton(stringResource(Res.string.artifact_close), onClose, Modifier.fillMaxWidth(), ButtonKind.Text)
        }
    }
}

@Composable
private fun ProfilePhoto(has: Boolean, version: Int, load: suspend () -> ApiResult<ByteArray>) {
    if (!has) return
    val image by produceState<ImageBitmap?>(null, version) {
        value = (load() as? ApiResult.Ok)?.let { decodeImage(it.value, PHOTO_SIDE) }
    }
    val bitmap = image ?: return
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        Image(bitmap, stringResource(Res.string.profile_photo), Modifier.size(PickleTheme.sizes.avatarLg * 2).clip(CircleShape), contentScale = ContentScale.Crop)
    }
}

@Composable
private fun ProfileText(name: String, pronouns: String, lightIntro: String, bio: String) {
    Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) {
        Text(name, style = MaterialTheme.typography.titleLarge)
        if (pronouns.isNotBlank()) Text(pronouns, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (lightIntro.isNotBlank()) Text(lightIntro, style = MaterialTheme.typography.titleSmall)
        if (bio.isNotBlank()) Text(bio, style = MaterialTheme.typography.bodyMedium)
    }
}
