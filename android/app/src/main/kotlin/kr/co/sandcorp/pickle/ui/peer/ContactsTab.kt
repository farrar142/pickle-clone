package kr.co.sandcorp.pickle.ui.peer

import androidx.compose.runtime.Composable
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.ui.EmptyState

/** 연락처 탭(명세 05 §10). */
@Composable
internal fun ContactsTab(title: Int) = EmptyState(title, R.string.empty_contacts)
