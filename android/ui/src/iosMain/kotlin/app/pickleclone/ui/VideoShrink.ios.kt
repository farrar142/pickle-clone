package app.pickleclone.ui

import app.pickleclone.protocol.VideoPolicy
import app.pickleclone.protocol.VideoTooLongException
import kotlin.coroutines.resume
import kotlin.math.roundToInt
import kotlinx.cinterop.CValue
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.useContents
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import platform.AVFoundation.*
import platform.CoreFoundation.CFRelease
import platform.CoreMedia.CMSampleBufferGetPresentationTimeStamp
import platform.CoreMedia.CMTime
import platform.CoreMedia.CMTimeGetSeconds
import platform.CoreMedia.CMTimeMake
import platform.Foundation.NSURL
import platform.UIKit.UIImage
import platform.darwin.dispatch_group_async
import platform.darwin.dispatch_group_create
import platform.darwin.dispatch_group_enter
import platform.darwin.dispatch_group_leave
import platform.darwin.dispatch_group_notify
import platform.darwin.dispatch_queue_create

/** `kCVPixelBufferPixelFormatTypeKey` 의 값. */
private const val PIXEL_FORMAT_KEY = "PixelFormatType"

/** `420v`. */
private const val PIXEL_420V = 875704438L
private const val PCM = 1819304813L
private const val AAC = 1633772320L

/**
 * [from] 의 동영상을 [policy] 대로 H.264 MP4 로 줄여 [out] 에 쓴다. 못 하면 false.
 * writer 에 원본의 메타데이터를 넘기지 않아 위치 정보가 남지 않는다. 정책보다 길면 [VideoTooLongException].
 */
@OptIn(ExperimentalForeignApi::class)
internal suspend fun shrinkVideo(from: String, out: String, policy: VideoPolicy): Boolean = withContext(Dispatchers.IO) {
    val asset = AVURLAsset(uRL = NSURL.fileURLWithPath(from), options = null)
    val seconds = CMTimeGetSeconds(asset.duration)
    if (seconds > policy.maxSeconds) throw VideoTooLongException()
    val video = asset.tracksWithMediaType(AVMediaTypeVideo).firstOrNull() as? AVAssetTrack ?: return@withContext false
    val audio = asset.tracksWithMediaType(AVMediaTypeAudio).firstOrNull() as? AVAssetTrack
    val (width, height) = video.naturalSize.useContents { width to height }
    if (width <= 0.0 || height <= 0.0) return@withContext false
    val scale = minOf(1.0, policy.longEdge / maxOf(width, height))
    fun even(v: Double) = ((v * scale / 2).roundToInt() * 2).coerceAtLeast(2)

    val reader = AVAssetReader(asset = asset, error = null)
    val writer = AVAssetWriter(uRL = NSURL.fileURLWithPath(out), fileType = AVFileTypeMPEG4, error = null)
    val color = mapOf<Any?, Any?>(
        AVVideoColorPrimariesKey to AVVideoColorPrimaries_ITU_R_709_2,
        AVVideoTransferFunctionKey to AVVideoTransferFunction_ITU_R_709_2,
        AVVideoYCbCrMatrixKey to AVVideoYCbCrMatrix_ITU_R_709_2,
    )
    // HDR 원본은 읽을 때 SDR(709)로 바꾼다.
    val videoOut = AVAssetReaderTrackOutput(video, mapOf<Any?, Any?>(PIXEL_FORMAT_KEY to PIXEL_420V, AVVideoColorPropertiesKey to color))
    val videoIn = AVAssetWriterInput(
        mediaType = AVMediaTypeVideo,
        outputSettings = mapOf<Any?, Any?>(
            AVVideoCodecKey to AVVideoCodecTypeH264,
            AVVideoWidthKey to even(width),
            AVVideoHeightKey to even(height),
            AVVideoColorPropertiesKey to color,
            AVVideoCompressionPropertiesKey to mapOf<Any?, Any?>(AVVideoAverageBitRateKey to policy.bitrate, AVVideoExpectedSourceFrameRateKey to policy.fps),
        ),
    )
    videoIn.transform = video.preferredTransform
    videoIn.expectsMediaDataInRealTime = false
    val tracks = mutableListOf<Pair<AVAssetReaderTrackOutput, AVAssetWriterInput>>(videoOut to videoIn)
    if (audio != null) {
        val audioOut = AVAssetReaderTrackOutput(audio, mapOf<Any?, Any?>("AVFormatIDKey" to PCM))
        val audioIn = AVAssetWriterInput(
            mediaType = AVMediaTypeAudio,
            outputSettings = mapOf<Any?, Any?>("AVFormatIDKey" to AAC, "AVNumberOfChannelsKey" to 2, "AVSampleRateKey" to 44_100, "AVEncoderBitRateKey" to 128_000),
        )
        audioIn.expectsMediaDataInRealTime = false
        tracks += audioOut to audioIn
    }
    for ((output, input) in tracks) {
        if (!reader.canAddOutput(output) || !writer.canAddInput(input)) return@withContext false
        reader.addOutput(output)
        writer.addInput(input)
    }
    if (!reader.startReading() || !writer.startWriting()) return@withContext false
    writer.startSessionAtSourceTime(CMTimeMake(0, 1))

    suspendCancellableCoroutine { waiting ->
        val group = dispatch_group_create()
        for ((index, track) in tracks.withIndex()) {
            val (output, input) = track
            var next = 0.0
            var finished = false
            dispatch_group_enter(group)
            input.requestMediaDataWhenReadyOnQueue(dispatch_queue_create("pickle.video.$index", null)) {
                while (!finished && input.readyForMoreMediaData) {
                    val sample = output.copyNextSampleBuffer()
                    var more = sample != null
                    if (sample != null) {
                        // 프레임 상한을 넘는 것은 건너뛴다.
                        val at = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sample))
                        if (input !== videoIn) {
                            more = input.appendSampleBuffer(sample)
                        } else if (at >= next - 0.001) {
                            more = input.appendSampleBuffer(sample)
                            next = maxOf(next + 1.0 / policy.fps, at)
                        }
                        CFRelease(sample)
                    }
                    if (!more) {
                        finished = true
                        input.markAsFinished()
                        dispatch_group_leave(group)
                    }
                }
            }
        }
        waiting.invokeOnCancellation {
            reader.cancelReading()
        }
        dispatch_group_notify(group, dispatch_queue_create("pickle.video.done", null)) {
            if (reader.status != AVAssetReaderStatusCompleted) {
                writer.cancelWriting()
                waiting.resume(false)
            } else {
                writer.finishWritingWithCompletionHandler { waiting.resume(writer.status == AVAssetWriterStatusCompleted) }
            }
        }
    }
}

/** 첫 장. 작은 그림에 쓴다. */
@OptIn(ExperimentalForeignApi::class)
internal fun firstFrame(path: String): UIImage? {
    val generator = AVAssetImageGenerator(asset = AVURLAsset(uRL = NSURL.fileURLWithPath(path), options = null))
    generator.appliesPreferredTrackTransform = true
    val image = generator.copyCGImageAtTime(CMTimeMake(0, 1), actualTime = null, error = null) ?: return null
    return UIImage.imageWithCGImage(image)
}

/** 다시 인코딩하지 않고 새 MP4 에 옮겨 담는다. 위치 정보는 버린다. 못 하면 false. */
internal suspend fun copyVideo(from: String, out: String): Boolean = suspendCancellableCoroutine { waiting ->
    val asset = AVURLAsset(uRL = NSURL.fileURLWithPath(from), options = null)
    val session = AVAssetExportSession.exportSessionWithAsset(asset, AVAssetExportPresetPassthrough)
    if (session == null) {
        waiting.resume(false)
    } else {
        session.outputURL = NSURL.fileURLWithPath(out)
        session.outputFileType = AVFileTypeMPEG4
        session.metadata = emptyList<Any?>()
        session.metadataItemFilter = AVMetadataItemFilter.metadataItemFilterForSharing()
        session.exportAsynchronouslyWithCompletionHandler { waiting.resume(session.status == AVAssetExportSessionStatusCompleted) }
    }
}
