package app.pickleclone.designsystem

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
    /** 시각 고르기 안에서 적용하는 글씨 배율의 상한. 넘으면 고정 크기인 시·분 칸에서 숫자가 잘린다. */
    val timePickerMaxFontScale: Float = 1.2f,
    /** 시각 고르기 창의 최대 폭. */
    val timeDialogWidth: Dp = 328.dp,
    val inputBarHeight: Dp = 48.dp,
    /** 입력칸 안 보내기·통화의 보이는 원. 눌리는 자리는 [touchTarget] 이다. */
    val composerDisc: Dp = 36.dp,
    val fileBadge: Dp = 40.dp,
    val qr: Dp = 200.dp,
    val divider: Dp = 1.dp,
    val progressStroke: Dp = 2.dp,
    /** 말풍선·카드 최대 폭(화면 폭 대비가 아니라 절대값). */
    val bubbleMaxWidth: Dp = 320.dp,
    /** 원문 상자의 최대 높이. 넘으면 상자 안에서 민다. */
    val codeBlockMax: Dp = 240.dp,
    /** 채팅 화면이 이보다 낮으면(가로 화면 + 키보드) 머리글을 접는다. */
    val lowChat: Dp = 200.dp,
    /** 모든 버튼의 최소 높이. */
    val button: Dp = 48.dp,
    /** 목록 한 줄의 최소 높이. */
    val row: Dp = 56.dp,
    val header: Dp = 56.dp,
    val tabHeader: Dp = 68.dp,
    /** 왼쪽 메뉴의 폭(화면이 좁으면 그 안에서)과, 그 안의 빈 목록·진행 자리. */
    val sideMenuWidth: Dp = 320.dp,
    val sideMenuState: Dp = 200.dp,
    /** 구역 시작선. */
    val rule: Dp = 2.dp,
    /** 지금 고른 곳의 초록 막대. */
    val markBar: Dp = 3.dp,
    val markWidth: Dp = 32.dp,
    /** 바깥에서 온 글의 세로줄. */
    val quoteBar: Dp = 3.dp,
    val buttonBorder: Dp = 1.5.dp,
    /** 답해야 하는 카드의 테두리. */
    val askBorder: Dp = 2.dp,
    val progress: Dp = 40.dp,
    val progressWidth: Dp = 4.dp,
    val progressSmallWidth: Dp = 3.dp,
    val pickleLg: Dp = 144.dp,
    /** 시작 화면·열쇠 화면의 피클 그림. */
    val pickleIntro: Dp = 64.dp,
    val pickleKey: Dp = 96.dp,
    /** 화면 전체 상태의 가운데 버튼 최소 폭. */
    val stateButtonWidth: Dp = 128.dp,
    /** 누르고 말하기에서 위로 이만큼 밀면 취소다. */
    val cancelSlide: Dp = 64.dp,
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
    val bubbleMine: Shape = RoundedCornerShape(topStart = 18.dp, topEnd = 4.dp, bottomEnd = 18.dp, bottomStart = 18.dp),
    val bubbleAgent: Shape = RoundedCornerShape(topStart = 4.dp, topEnd = 18.dp, bottomEnd = 18.dp, bottomStart = 18.dp),
    val card: Shape = RoundedCornerShape(12.dp),
    val button: Shape = RoundedCornerShape(10.dp),
    val field: Shape = RoundedCornerShape(10.dp),
    val badge: Shape = RoundedCornerShape(8.dp),
    val dialog: Shape = RoundedCornerShape(16.dp),
    val sheet: Shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
    val pill: Shape = CircleShape,
    /** 채팅 입력칸. 한 줄에서는 알약이고, 여러 줄로 높아져도 모서리는 커지지 않는다. */
    val composer: Shape = RoundedCornerShape(28.dp),
)

internal val PickleMaterialShapes = Shapes(
    // 입력 칸·메뉴·아래 알림이 extraSmall, 확인 창이 extraLarge 를 쓴다.
    extraSmall = RoundedCornerShape(10.dp),
    small = RoundedCornerShape(8.dp),
    medium = RoundedCornerShape(12.dp),
    large = RoundedCornerShape(16.dp),
    extraLarge = RoundedCornerShape(16.dp),
)
