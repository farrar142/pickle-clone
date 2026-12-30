@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package app.pickleclone.ui

import android.content.Context
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.media3.common.Effect
import androidx.media3.common.MediaItem
import androidx.media3.common.Metadata
import androidx.media3.common.MimeTypes
import androidx.media3.effect.FrameDropEffect
import androidx.media3.effect.Presentation
import androidx.media3.muxer.Muxer
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.FrameworkMuxer
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import app.pickleclone.protocol.VideoPolicy
import app.pickleclone.protocol.VideoTooLongException
import java.io.File
import kotlin.coroutines.resume
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

private class VideoInfo(val durationMs: Long, val width: Int, val height: Int)

private fun infoOf(context: Context, uri: Uri): VideoInfo? = runCatching {
    val retriever = MediaMetadataRetriever()
    try {
        retriever.setDataSource(context, uri)
        fun read(key: Int) = retriever.extractMetadata(key)?.toLongOrNull()
        val width = read(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)!!.toInt()
        val height = read(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)!!.toInt()
        // 세워 찍은 것은 보이는 방향의 가로·세로로 바꾼다.
        val turned = (read(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION) ?: 0L) % 180L != 0L
        VideoInfo(read(MediaMetadataRetriever.METADATA_KEY_DURATION)!!, if (turned) height else width, if (turned) width else height)
    } finally {
        retriever.release()
    }
}.getOrNull()

/**
 * 원본의 위치 정보가 따라오지 않게 컨테이너 메타데이터를 버린다.
 * media3 기본 muxer 는 `moov` 자리를 400KB 쯤 미리 잡아 짧은 영상이 원본보다 커지므로 플랫폼 muxer 를 쓴다.
 */
private object BareMuxer : Muxer.Factory by FrameworkMuxer.Factory() {
    private val base = FrameworkMuxer.Factory()

    override fun create(path: String): Muxer {
        val muxer = base.create(path)
        return object : Muxer by muxer {
            override fun addMetadataEntry(metadataEntry: Metadata.Entry) = Unit
        }
    }
}

/**
 * [uri] 의 동영상을 [policy] 대로 H.264 MP4 로 줄여 [out] 에 쓴다. 못 하면 false.
 * 정책보다 길면 [VideoTooLongException].
 */
internal suspend fun shrinkVideo(context: Context, uri: Uri, out: File, policy: VideoPolicy): Boolean {
    val info = withContext(Dispatchers.IO) { infoOf(context, uri) } ?: return false
    if (info.durationMs > policy.maxSeconds * 1000L) throw VideoTooLongException()
    val effects = buildList<Effect> {
        add(FrameDropEffect.createDefaultFrameDropEffect(policy.fps.toFloat()))
        val long = maxOf(info.width, info.height)
        if (long > policy.longEdge) {
            // 인코더는 짝수 크기를 받는다.
            val height = (info.height.toDouble() * policy.longEdge / long / 2).roundToInt() * 2
            add(Presentation.createForHeight(height.coerceAtLeast(2)))
        }
    }
    return transform(context, uri, out, effects, policy.bitrate)
}

/** 다시 인코딩하지 않고 새 MP4 에 옮겨 담는다. 컨테이너의 위치 정보는 버린다. 못 하면 false. */
internal suspend fun copyVideo(context: Context, uri: Uri, out: File): Boolean = transform(context, uri, out, emptyList(), bitrate = null)

private suspend fun transform(context: Context, uri: Uri, out: File, effects: List<Effect>, bitrate: Int?): Boolean =
    // Transformer 는 만든 스레드(Looper)에서만 부른다.
    withContext(Dispatchers.Main) {
        suspendCancellableCoroutine { waiting ->
            val builder = Transformer.Builder(context)
            // 비트레이트가 없으면 다시 인코딩하지 않고 옮겨 담는다.
            if (bitrate != null) {
                builder.setVideoMimeType(MimeTypes.VIDEO_H264)
                    .setAudioMimeType(MimeTypes.AUDIO_AAC)
                    .setEncoderFactory(
                        DefaultEncoderFactory.Builder(context)
                            .setRequestedVideoEncoderSettings(VideoEncoderSettings.Builder().setBitrate(bitrate).build())
                            .build(),
                    )
            }
            val transformer = builder
                .setMuxerFactory(BareMuxer)
                .addListener(object : Transformer.Listener {
                    override fun onCompleted(composition: Composition, exportResult: ExportResult) = waiting.resume(true)

                    override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) = waiting.resume(false)
                })
                .build()
            val item = EditedMediaItem.Builder(MediaItem.fromUri(uri)).setEffects(Effects(emptyList(), effects)).build()
            val composition = Composition.Builder(EditedMediaItemSequence.Builder(item).build())
                // HDR 을 바꾸라고 하면 옮겨 담지 않고 다시 인코딩한다.
                .apply { if (bitrate != null) setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL) }
                .build()
            waiting.invokeOnCancellation { Handler(Looper.getMainLooper()).post { transformer.cancel() } }
            runCatching { transformer.start(composition, out.path) }.onFailure { waiting.resume(false) }
        }
    }

/** 첫 장. 작은 그림에 쓴다. */
internal fun firstFrame(file: File) = runCatching {
    val retriever = MediaMetadataRetriever()
    try {
        retriever.setDataSource(file.path)
        retriever.getFrameAtTime(0)
    } finally {
        retriever.release()
    }
}.getOrNull()
