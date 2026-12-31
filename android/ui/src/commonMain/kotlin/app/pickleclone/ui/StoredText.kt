package app.pickleclone.ui

import androidx.compose.runtime.Composable
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.stored_answered
import app.pickleclone.ui.resources.stored_approval_waiting
import app.pickleclone.ui.resources.stored_behind
import app.pickleclone.ui.resources.stored_cancelled
import app.pickleclone.ui.resources.stored_card_saved
import app.pickleclone.ui.resources.stored_choice_waiting
import app.pickleclone.ui.resources.stored_enter_here
import app.pickleclone.ui.resources.stored_forgot_id
import app.pickleclone.ui.resources.stored_forgot_password
import app.pickleclone.ui.resources.stored_handed
import app.pickleclone.ui.resources.stored_input_waiting
import app.pickleclone.ui.resources.stored_pay_here
import app.pickleclone.ui.resources.stored_preparing
import app.pickleclone.ui.resources.stored_saved
import app.pickleclone.ui.resources.stored_sent
import app.pickleclone.ui.resources.stored_turned_on
import app.pickleclone.ui.resources.stored_takeover_capped
import app.pickleclone.ui.resources.stored_takeover_done
import app.pickleclone.ui.resources.stored_takeover_expired
import app.pickleclone.ui.resources.stored_takeover_lost
import org.jetbrains.compose.resources.stringResource

/**
 * 서버가 카드에 저장한 상태 말은 만든 때의 언어로 남는다. 아는 말이면 화면 언어로 바꿔 그린다.
 */
private val STORED = listOf(
    listOf("앞 일이 끝나면 시작해요", "Starts after the earlier task finishes", "前の作業が終わると始めます") to Res.string.stored_behind,
    listOf("입력을 기다리는 중", "Waiting for input", "入力待ち") to Res.string.stored_input_waiting,
    listOf("선택을 기다리는 중", "Waiting for your choice", "選択を待っています") to Res.string.stored_choice_waiting,
    listOf("허락을 기다리는 중", "Waiting for permission", "許可を待っています") to Res.string.stored_approval_waiting,
    listOf("답을 받았어요", "Got your answer", "回答を受け取りました") to Res.string.stored_answered,
    listOf("준비하는 중", "Getting ready", "準備中") to Res.string.stored_preparing,
    listOf("「다 했어요」를 눌렀어요", "You tapped “I’m done”", "「終わりました」を押しました") to Res.string.stored_takeover_done,
    listOf("시간이 지나 닫았어요", "Closed because time ran out", "時間切れで閉じました") to Res.string.stored_takeover_expired,
    listOf("화면이 닫혔어요", "The screen closed", "画面が閉じました") to Res.string.stored_takeover_lost,
    listOf("컴퓨터를 더 켜 둘 수 없어 닫았어요", "Closed because the computer could not stay on any longer", "コンピューターをこれ以上起動しておけないため閉じました") to Res.string.stored_takeover_capped,
    listOf("취소됨", "Cancelled", "キャンセル済み") to Res.string.stored_cancelled,
    listOf("금고에 저장했어요", "Saved to the vault", "金庫に保存しました") to Res.string.stored_saved,
    listOf("카드를 저장했어요", "Card saved", "カードを保存しました") to Res.string.stored_card_saved,
    listOf("켰어요", "Turned on", "オンにしました") to Res.string.stored_turned_on,
    listOf("결제하고 이곳에 넣기로 했어요", "Decided to pay and enter it here", "支払ってここに入力することにしました") to Res.string.stored_pay_here,
    listOf("이곳에 넣기로 했어요", "Decided to enter it here", "ここに入力することにしました") to Res.string.stored_enter_here,
    listOf("보냈어요", "Sent", "送りました") to Res.string.stored_sent,
    listOf("맡겼어요", "Handed over", "預けました") to Res.string.stored_handed,
    listOf("비밀번호를 모른다고 했어요", "You said you don’t know the password", "パスワードが分からないと回答しました") to Res.string.stored_forgot_password,
    listOf("아이디를 모른다고 했어요", "You said you don’t know your username", "IDがわからないとのことです") to Res.string.stored_forgot_id,
)

@Composable
internal fun storedText(text: String): String = STORED.firstOrNull { text in it.first }?.let { stringResource(it.second) } ?: text
