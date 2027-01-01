package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.Partner
import app.pickleclone.protocol.partners
import app.pickleclone.ui.rememberOpenLink
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.partner_business
import app.pickleclone.ui.resources.partner_consult
import app.pickleclone.ui.resources.partner_gift
import app.pickleclone.ui.resources.partner_proxy
import app.pickleclone.ui.resources.partner_signature
import app.pickleclone.ui.resources.partner_title
import app.pickleclone.ui.resources.partner_travel
import org.jetbrains.compose.resources.stringResource

/** 파트너 서비스 목록. MCP 방식은 MCP 연결 줄에 있어 여기서는 뺀다. 하나도 없으면 그리지 않는다. */
@Composable
internal fun PartnerSection() {
    val server = LocalProactive.current.server ?: return
    var partners by remember { mutableStateOf<List<Partner>>(emptyList()) }
    LaunchedEffect(server) {
        val r = server.sessions.authorized { server.api.partners(it) }
        if (r is ApiResult.Ok) partners = r.value.partners.filter { it.method != "mcp" }
    }
    if (partners.isEmpty()) return
    val openLink = rememberOpenLink()
    Column(Modifier.fillMaxWidth()) {
        SectionTitle(stringResource(Res.string.partner_title))
        for (partner in partners) {
            val kind = when (partner.kind) {
                "travel" -> Res.string.partner_travel
                "gift" -> Res.string.partner_gift
                "business" -> Res.string.partner_business
                "proxy" -> Res.string.partner_proxy
                "consult" -> Res.string.partner_consult
                "signature" -> Res.string.partner_signature
                else -> null
            }?.let { stringResource(it) }
            ListRow(
                partner.name ?: kind.orEmpty(),
                detail = listOfNotNull(kind.takeIf { partner.name != null }, partner.description).joinToString(" · ").ifEmpty { null },
                onClick = partner.url?.let { url -> { openLink(url) } },
            )
        }
    }
}
