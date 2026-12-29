package app.pickleclone.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

class AttachmentProtocolTest {
    @Test
    fun messageSendCarriesAttachmentsAndDictatedSpans() {
        assertEquals(
            """{"type":"message.send","payload":{"clientId":"c","text":""}}""",
            ClientMessages.send("c", ""),
        )
        assertEquals(
            """{"type":"message.send","payload":{"clientId":"c","text":"","attachments":["a","b"],"dictated":[{"start":0,"end":2}]}}""",
            ClientMessages.send("c", "", listOf("a", "b"), listOf(DictatedSpan(0, 2))),
        )
    }

    @Test
    fun readsDeletedArtifactAndDeviceRequest() {
        val deleted = parseServerEvent("""{"id":1,"type":"artifact.deleted","payload":{"artifactId":"a"}}""")
        assertEquals("a", assertIs<ServerEvent.ArtifactDeleted>(deleted).artifactId)
        val request = parseServerEvent("""{"id":2,"type":"device.request","payload":{"requestId":"r","deviceId":"d","kind":"calendar.read","params":{}}}""")
        assertEquals("calendar.read", assertIs<ServerEvent.DeviceRequest>(request).kind)
    }
}
