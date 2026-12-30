package io.harnessy.companion.nativeapp

import org.junit.Assert.*
import org.junit.Test

class CloudTest {
    @Test fun restrictsTokensToExplicitHttpsOrigins() {
        assertEquals("https://demo.example:7443/harnessy-cloud/v1", cloudEndpoint("https://demo.example:7443/").toString())
        for (url in listOf("http://demo.example", "https://user@demo.example", "https://demo.example/x",
            "https://demo.example?x", "https://demo.example/#x", "https://demo.example/../")) assertNull(cloudEndpoint(url))
    }

    @Test fun cancellationEndsAtDispatch() {
        val task = CloudTask("task", "test", "file", "rev", "queued", "", "", "", 0)
        for (phase in listOf("queued", "fetching", "requesting", "verifying", "ready", "uncertain", "failed", "cancelled")) {
            val row = task.copy(status = phase)
            assertEquals(phase in listOf("queued", "fetching"), row.cancellable)
            assertEquals(phase in listOf("queued", "fetching", "requesting", "verifying"), row.active)
        }
    }
}
