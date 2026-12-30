package app.pickleclone.designsystem

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color

/** 아이콘이 없는 바깥 서비스를 그 서비스 색 [rgb] 의 원과 글자로 그린다. 색은 밝기 테마를 따르지 않는다. */
@Composable
fun LetterCircle(letter: String, rgb: Long, modifier: Modifier = Modifier) {
    Box(modifier.clip(CircleShape).background(Color(0xFF000000 or rgb)), Alignment.Center) {
        Text(letter, color = Color.White, style = MaterialTheme.typography.titleSmall)
    }
}
