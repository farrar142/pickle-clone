package app.pickleclone

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ServerPin
import app.pickleclone.ui.SelfServerScreen
import app.pickleclone.ui.matchSystemBarIcons
import java.io.IOException

/** `self` 빌드의 첫 화면: 서버 주소를 넣고 지문을 확인한다. 저장한 뒤에야 [MainActivity] 가 클라이언트를 만든다. */
class SelfServerActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        matchSystemBarIcons()
        setContent {
            PickleTheme {
                SelfServerScreen(
                    probe = { url ->
                        withContext(Dispatchers.IO) {
                            try {
                                ServerPin.probe(url.host, url.port)
                            } catch (_: IOException) {
                                null
                            }
                        }
                    },
                    onConfirm = { url, pin ->
                        SelfServer.save(this, url, pin)
                        startActivity(Intent(this, MainActivity::class.java))
                        finish()
                    },
                )
            }
        }
    }
}
