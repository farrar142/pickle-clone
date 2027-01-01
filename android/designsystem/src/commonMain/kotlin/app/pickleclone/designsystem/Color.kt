package app.pickleclone.designsystem

import androidx.compose.material3.ColorScheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color

// 값의 원본은 docs/design/system.md 의 색 표다. 바꾸면 둘 다 바꾼다.

internal val LightColors: ColorScheme = lightColorScheme(
    primary = Color(0xFF1E6B45),
    onPrimary = Color(0xFFFFFFFF),
    primaryContainer = Color(0xFFC8EBD5),
    onPrimaryContainer = Color(0xFF002112),
    inversePrimary = Color(0xFF8FD5A9),
    secondary = Color(0xFF7A5300),
    onSecondary = Color(0xFFFFFFFF),
    secondaryContainer = Color(0xFFFFDDA6),
    onSecondaryContainer = Color(0xFF2B1800),
    tertiary = Color(0xFF3D6373),
    onTertiary = Color(0xFFFFFFFF),
    tertiaryContainer = Color(0xFFC1E8FB),
    onTertiaryContainer = Color(0xFF001F29),
    background = Color(0xFFFBF9F4),
    onBackground = Color(0xFF1B1C19),
    surface = Color(0xFFFBF9F4),
    onSurface = Color(0xFF1B1C19),
    surfaceVariant = Color(0xFFF1EFE8),
    onSurfaceVariant = Color(0xFF51564E),
    surfaceTint = Color(0xFF1E6B45),
    inverseSurface = Color(0xFF1B1C19),
    inverseOnSurface = Color(0xFFFBF9F4),
    error = Color(0xFFBA1A1A),
    onError = Color(0xFFFFFFFF),
    errorContainer = Color(0xFFFFE9E6),
    onErrorContainer = Color(0xFF8C0F0F),
    outline = Color(0xFF767A72),
    outlineVariant = Color(0xFFDEDDD3),
    scrim = Color(0xFF000000),
    surfaceBright = Color(0xFFFBF9F4),
    surfaceDim = Color(0xFFDBDAD4),
    surfaceContainerLowest = Color(0xFFFFFFFF),
    surfaceContainerLow = Color(0xFFFBF9F4),
    surfaceContainer = Color(0xFFF1EFE8),
    surfaceContainerHigh = Color(0xFFF1EFE8),
    surfaceContainerHighest = Color(0xFFE9E7DF),
)

internal val DarkColors: ColorScheme = darkColorScheme(
    primary = Color(0xFF8FD5A9),
    onPrimary = Color(0xFF00391F),
    primaryContainer = Color(0xFF005231),
    onPrimaryContainer = Color(0xFFABF2C4),
    inversePrimary = Color(0xFF1E6B45),
    secondary = Color(0xFFF9BC4E),
    onSecondary = Color(0xFF462B00),
    secondaryContainer = Color(0xFF4C3600),
    onSecondaryContainer = Color(0xFFFFDDA6),
    tertiary = Color(0xFFA5CCDF),
    onTertiary = Color(0xFF073543),
    tertiaryContainer = Color(0xFF244C5A),
    onTertiaryContainer = Color(0xFFC1E8FB),
    background = Color(0xFF121411),
    onBackground = Color(0xFFE3E3DD),
    surface = Color(0xFF121411),
    onSurface = Color(0xFFE3E3DD),
    surfaceVariant = Color(0xFF1F221E),
    onSurfaceVariant = Color(0xFFC3C8BD),
    surfaceTint = Color(0xFF8FD5A9),
    inverseSurface = Color(0xFFE3E3DD),
    inverseOnSurface = Color(0xFF121411),
    error = Color(0xFFFFB4AB),
    onError = Color(0xFF690005),
    errorContainer = Color(0xFF4A1512),
    onErrorContainer = Color(0xFFFFDAD6),
    outline = Color(0xFF8D9288),
    outlineVariant = Color(0xFF3A3F37),
    scrim = Color(0xFF000000),
    surfaceBright = Color(0xFF383A36),
    surfaceDim = Color(0xFF121411),
    surfaceContainerLowest = Color(0xFF2A2D28),
    surfaceContainerLow = Color(0xFF1A1C19),
    surfaceContainer = Color(0xFF1F221E),
    surfaceContainerHigh = Color(0xFF2A2D28),
    surfaceContainerHighest = Color(0xFF333731),
)

/** QR 은 테마와 무관하게 흰 바탕에 검은 점이어야 읽힌다. */
/** 옅은 색은 밝은 바탕과의 대비 대신 눈동자([LookDark])와 3:1 이상이다. */
val PastelLookColors = setOf("sky", "mint", "beige", "lavender", "lightpink", "lightblue")

/** 피클 모습의 색(명세 19 §2). 테마와 무관하고, 옅은 색이 아니면 두 테마의 바탕 모두에 3:1 이상이다. */
val LookPalette: Map<String, Color> = mapOf(
    "green" to Color(0xFF1F7047),
    "blue" to Color(0xFF2F6FC4),
    "purple" to Color(0xFF7E57C2),
    "pink" to Color(0xFFC2477E),
    "red" to Color(0xFFC94A3F),
    "orange" to Color(0xFFB8651A),
    "yellow" to Color(0xFF96741A),
    "gray" to Color(0xFF6E7370),
    "brown" to Color(0xFF8D6A5A),
    "indigo" to Color(0xFF5C6BC0),
    "teal" to Color(0xFF00857A),
    "olive" to Color(0xFF6B7F22),
    "sky" to Color(0xFF8ACDEA),
    "mint" to Color(0xFF93D9BC),
    "beige" to Color(0xFFD9C4A1),
    "lavender" to Color(0xFFC2B0E8),
    "lightpink" to Color(0xFFF2B3C8),
    "lightblue" to Color(0xFFAAC6F0),
    "grass" to Color(0xFF55902E),
)
internal val LookLight = Color(0xFFFFFFFF)
internal val LookDark = Color(0xFF14201A)

val QrDark = Color(0xFF000000)
val QrLight = Color(0xFFFFFFFF)

/** Material 역할에 없는 의미 색. */
@Immutable
data class PickleSemanticColors(
    val success: Color,
    val onSuccess: Color,
    val successContainer: Color,
    val onSuccessContainer: Color,
    val warning: Color,
    val onWarning: Color,
    val warningContainer: Color,
    val onWarningContainer: Color,
    val info: Color,
    val onInfo: Color,
    val infoContainer: Color,
    val onInfoContainer: Color,
    /** 내가 보낸 말풍선. */
    val bubbleMine: Color,
    val onBubbleMine: Color,
    /** 피클이 보낸 말풍선·작업 카드 바탕. */
    val bubbleAgent: Color,
    val onBubbleAgent: Color,
    /** 답해야 하는 카드·입력 칸의 바탕. */
    val surfaceRaised: Color,
    /** 못 누르는 것의 글자. */
    val textOff: Color,
    /** 진행 중·켜짐의 옅은 초록 면. */
    val tonal: Color,
    val onTonal: Color,
    /** 머스터드: 내가 답해야 하는 것에만. */
    val askLine: Color,
    val askBand: Color,
    val onAskBand: Color,
    /** 끊기·종료 면. */
    val dangerFill: Color,
    val onDangerFill: Color,
    /** 피클 그림의 둥근 바탕. */
    val disc: Color,
)

internal val LightSemantic = PickleSemanticColors(
    success = Color(0xFF1E7A3E),
    onSuccess = Color(0xFFFFFFFF),
    successContainer = Color(0xFFC9F0D2),
    onSuccessContainer = Color(0xFF002109),
    warning = Color(0xFF8A5100),
    onWarning = Color(0xFFFFFFFF),
    warningContainer = Color(0xFFFFDCBE),
    onWarningContainer = Color(0xFF2C1600),
    info = Color(0xFF36618E),
    onInfo = Color(0xFFFFFFFF),
    infoContainer = Color(0xFFD1E4FF),
    onInfoContainer = Color(0xFF001D36),
    bubbleMine = Color(0xFF1E6B45),
    onBubbleMine = Color(0xFFFFFFFF),
    bubbleAgent = Color(0xFFF1EFE8),
    onBubbleAgent = Color(0xFF1B1C19),
    surfaceRaised = Color(0xFFFFFFFF),
    textOff = Color(0xFF62675F),
    tonal = Color(0xFFE3F2E8),
    onTonal = Color(0xFF0B4A2C),
    askLine = Color(0xFFD99A1C),
    askBand = Color(0xFFFFDDA6),
    onAskBand = Color(0xFF3F2900),
    dangerFill = Color(0xFFBA1A1A),
    onDangerFill = Color(0xFFFFFFFF),
    disc = Color(0xFF1E6B45),
)

internal val DarkSemantic = PickleSemanticColors(
    success = Color(0xFF7EDB97),
    onSuccess = Color(0xFF003914),
    successContainer = Color(0xFF0F5227),
    onSuccessContainer = Color(0xFFC9F0D2),
    warning = Color(0xFFFFB869),
    onWarning = Color(0xFF4A2800),
    warningContainer = Color(0xFF6A3C00),
    onWarningContainer = Color(0xFFFFDCBE),
    info = Color(0xFFA0CAFD),
    onInfo = Color(0xFF003258),
    infoContainer = Color(0xFF194975),
    onInfoContainer = Color(0xFFD1E4FF),
    bubbleMine = Color(0xFF005231),
    onBubbleMine = Color(0xFFC9F8DA),
    bubbleAgent = Color(0xFF1F221E),
    onBubbleAgent = Color(0xFFE3E3DD),
    surfaceRaised = Color(0xFF2A2D28),
    textOff = Color(0xFFA2A89D),
    tonal = Color(0xFF1C3A2A),
    onTonal = Color(0xFFB5EFCB),
    askLine = Color(0xFFE0A83E),
    askBand = Color(0xFF4C3600),
    onAskBand = Color(0xFFFFDDA6),
    dangerFill = Color(0xFFC62F2A),
    onDangerFill = Color(0xFFFFFFFF),
    disc = Color(0xFF1E6B45),
)
