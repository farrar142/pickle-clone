package kr.co.sandcorp.pickle.designsystem

import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Shapes
import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** 간격. 4dp 격자. */
@Immutable
data class PickleSpacing(
    val none: Dp = 0.dp,
    val xxs: Dp = 2.dp,
    val xs: Dp = 4.dp,
    val sm: Dp = 8.dp,
    val md: Dp = 12.dp,
    val lg: Dp = 16.dp,
    val xl: Dp = 20.dp,
    val xxl: Dp = 24.dp,
    val xxxl: Dp = 32.dp,
    /** 화면 좌우 여백. */
    val screenHorizontal: Dp = 16.dp,
    /** 카드 안쪽 여백. */
    val cardPadding: Dp = 16.dp,
    /** 카드 안 줄 사이. */
    val cardGap: Dp = 4.dp,
)

/** 아이콘·터치 영역·막대 같은 고정 크기. */
@Immutable
data class PickleSizes(
    val iconSm: Dp = 16.dp,
    val iconMd: Dp = 20.dp,
    val icon: Dp = 24.dp,
    val iconLg: Dp = 32.dp,
    val touchTarget: Dp = 48.dp,
    val avatarSm: Dp = 32.dp,
    val avatar: Dp = 40.dp,
    val avatarLg: Dp = 72.dp,
    val tabBarHeight: Dp = 64.dp,
    /** 탭 이름에 적용하는 글씨 배율의 상한. 넘으면 다섯 칸 폭에 긴 이름이 한 줄로 안 들어간다(#192). */
    val tabLabelMaxFontScale: Float = 1.3f,
    val inputBarHeight: Dp = 52.dp,
    val fileBadge: Dp = 40.dp,
    val qr: Dp = 200.dp,
    val divider: Dp = 1.dp,
    val progressStroke: Dp = 2.dp,
    /** 말풍선·카드 최대 폭(화면 폭 대비가 아니라 절대값). */
    val bubbleMaxWidth: Dp = 320.dp,
)

/** 높이(그림자). 기본은 평평하게, 떠야 하는 것만 올린다. */
@Immutable
data class PickleElevation(
    val flat: Dp = 0.dp,
    val raised: Dp = 1.dp,
    val floating: Dp = 3.dp,
    val overlay: Dp = 6.dp,
)

/** 투명도. */
@Immutable
data class PickleAlpha(
    /** 서버에 아직 안 닿은 내 말풍선. */
    val pending: Float = 0.6f,
    /** 아직 기능이 없는 줄. */
    val disabled: Float = 0.38f,
)

/** Material Shapes 밖의 모양. */
@Immutable
data class PickleShapes(
    val bubbleMine: Shape = RoundedCornerShape(topStart = 20.dp, topEnd = 6.dp, bottomEnd = 20.dp, bottomStart = 20.dp),
    val bubbleAgent: Shape = RoundedCornerShape(topStart = 6.dp, topEnd = 20.dp, bottomEnd = 20.dp, bottomStart = 20.dp),
    val card: Shape = RoundedCornerShape(16.dp),
    val sheet: Shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
    val pill: Shape = CircleShape,
)

internal val PickleMaterialShapes = Shapes(
    extraSmall = RoundedCornerShape(4.dp),
    small = RoundedCornerShape(8.dp),
    medium = RoundedCornerShape(12.dp),
    large = RoundedCornerShape(16.dp),
    extraLarge = RoundedCornerShape(24.dp),
)
